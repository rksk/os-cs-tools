// Copyright (c) 2026 WSO2 LLC. (https://www.wso2.com).
//
// WSO2 LLC. licenses this file to you under the Apache License,
// Version 2.0 (the "License"); you may not use this file except
// in compliance with the License.
// You may obtain a copy of the License at
//
// http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied. See the License for the
// specific language governing permissions and limitations
// under the License.

package service

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/wso2-open-operations/cs-tools/entity-service/internal/apierror"
	"github.com/wso2-open-operations/cs-tools/entity-service/internal/domain"
)

const (
	visCallerProject = "aaaaaaaa-0000-4000-8000-000000000001"
	visOtherProject  = "aaaaaaaa-0000-4000-8000-000000000002"
	visCallerEmail   = "jane.doe@example.com"
)

// visCustomerScope is a customer caller registered on visCallerProject only.
func visCustomerScope() AccessService {
	return stubAccessServiceWithScope{scope: AccessScope{ProjectIDs: []string{visCallerProject}, ViewerEmail: visCallerEmail}}
}

// visRepo serves one customer record whose contact rows are the given access.
func visRepo(email string, access ...domain.UserContactAccess) stubUserRepo {
	return stubUserRepo{
		getUserDetail: func(context.Context, string) (domain.UserDetail, error) {
			return domain.UserDetail{ID: userDetailTestID, Email: email, UserType: domain.UserTypeCustomer, Active: true}, nil
		},
		getUserRoles:  func(context.Context, string) ([]string, error) { return nil, nil },
		getUserGroups: func(context.Context, string) ([]domain.UserGroupRef, error) { return nil, nil },
		getUserProjectAccess: func(context.Context, string) ([]domain.UserContactAccess, error) {
			return access, nil
		},
	}
}

func visAccess(project string, registered bool) domain.UserContactAccess {
	state := "INVITED"
	if registered {
		state = "REGISTERED"
	}
	return domain.UserContactAccess{ProjectID: project, RegistrationState: state, GrantsCaseAccess: registered}
}

func TestUserService_GetUser_CallerScope(t *testing.T) {
	ctx := context.Background()

	t.Run("a customer reads a user registered on one of their projects", func(t *testing.T) {
		repo := visRepo("john.roe@example.com", visAccess(visCallerProject, true), visAccess(visOtherProject, true))
		got, err := NewUserService(repo, visCustomerScope(), "").GetUser(ctx, userDetailTestID)
		if err != nil {
			t.Fatal(err)
		}
		if got.ID != userDetailTestID {
			t.Errorf("got %+v", got)
		}
		// Only the shared project is listed, not the user's other memberships.
		if len(got.ProjectAccess) != 1 || got.ProjectAccess[0].ProjectID != visCallerProject {
			t.Errorf("projectAccess = %+v, want only the shared project", got.ProjectAccess)
		}
	})

	t.Run("a customer does not see a user outside their projects", func(t *testing.T) {
		repo := visRepo("outside.person@example.com", visAccess(visOtherProject, true))
		_, err := NewUserService(repo, visCustomerScope(), "").GetUser(ctx, userDetailTestID)
		var nf *apierror.NotFoundError
		if !errors.As(err, &nf) {
			t.Fatalf("err = %v, want NotFoundError", err)
		}
	})

	t.Run("an invited but unregistered contact on their project is not visible", func(t *testing.T) {
		repo := visRepo("invited.person@example.com", visAccess(visCallerProject, false))
		_, err := NewUserService(repo, visCustomerScope(), "").GetUser(ctx, userDetailTestID)
		var nf *apierror.NotFoundError
		if !errors.As(err, &nf) {
			t.Fatalf("err = %v, want NotFoundError", err)
		}
	})

	t.Run("a customer with no projects sees only their own profile", func(t *testing.T) {
		noProjects := stubAccessServiceWithScope{scope: AccessScope{ViewerEmail: visCallerEmail}}
		_, err := NewUserService(visRepo("john.roe@example.com", visAccess(visCallerProject, true)), noProjects, "").GetUser(ctx, userDetailTestID)
		var nf *apierror.NotFoundError
		if !errors.As(err, &nf) {
			t.Fatalf("err = %v, want NotFoundError", err)
		}
	})

	t.Run("a customer reads their own profile, email compared case-insensitively, with every project listed", func(t *testing.T) {
		repo := visRepo("Jane.Doe@Example.com", visAccess(visOtherProject, true))
		got, err := NewUserService(repo, visCustomerScope(), "").GetUser(ctx, userDetailTestID)
		if err != nil {
			t.Fatal(err)
		}
		if len(got.ProjectAccess) != 1 || got.ProjectAccess[0].ProjectID != visOtherProject {
			t.Errorf("projectAccess = %+v, want the caller's own full list", got.ProjectAccess)
		}
	})

	t.Run("an internal caller reads any user unchanged", func(t *testing.T) {
		repo := visRepo("outside.person@example.com", visAccess(visOtherProject, true))
		got, err := NewUserService(repo, alwaysUnrestrictedAccess{}, "").GetUser(ctx, userDetailTestID)
		if err != nil {
			t.Fatal(err)
		}
		if len(got.ProjectAccess) != 1 {
			t.Errorf("projectAccess = %+v", got.ProjectAccess)
		}
	})

	t.Run("an unresolvable caller is refused and nothing is returned", func(t *testing.T) {
		repo := visRepo("john.roe@example.com", visAccess(visCallerProject, true))
		_, err := NewUserService(repo, erroringAccess{err: &apierror.UnauthorizedError{Msg: "no identity"}}, "").GetUser(ctx, userDetailTestID)
		var ue *apierror.UnauthorizedError
		if !errors.As(err, &ue) {
			t.Fatalf("err = %v, want UnauthorizedError", err)
		}
	})

	t.Run("no access service fails closed", func(t *testing.T) {
		repo := visRepo("john.roe@example.com", visAccess(visCallerProject, true))
		_, err := NewUserService(repo, nil, "").GetUser(ctx, userDetailTestID)
		var fe *apierror.ForbiddenError
		if !errors.As(err, &fe) {
			t.Fatalf("err = %v, want ForbiddenError", err)
		}
	})

	t.Run("out-of-scope and nonexistent ids give byte-identical errors, whatever the id casing", func(t *testing.T) {
		upper := "AAAAAAAA-0000-4000-8000-0000000000AB"
		repo := visRepo("outside.person@example.com", visAccess(visOtherProject, true))
		missing := stubUserRepo{getUserDetail: func(_ context.Context, id string) (domain.UserDetail, error) {
			return domain.UserDetail{}, &apierror.NotFoundError{Msg: "no user found with id: " + id}
		}}
		for _, id := range []string{userDetailTestID, upper} {
			_, hidden := NewUserService(repo, visCustomerScope(), "").GetUser(ctx, id)
			_, gone := NewUserService(missing, visCustomerScope(), "").GetUser(ctx, id)
			if hidden == nil || gone == nil || hidden.Error() != gone.Error() {
				t.Fatalf("id %s: hidden = %v, missing = %v, want identical", id, hidden, gone)
			}
			if strings.Contains(strings.ToLower(hidden.Error()), strings.ToLower(id)) {
				t.Errorf("error %q echoes the id", hidden.Error())
			}
			if hidden.Error() != "user not found" {
				t.Errorf("error = %q, want the constant message", hidden.Error())
			}
		}
	})
}

// A cached full record must not widen what a later caller sees.
func TestCachedUserService_GetUser_ScopeAppliesOnCacheHit(t *testing.T) {
	ctx := context.Background()
	repo := visRepo("outside.person@example.com", visAccess(visOtherProject, true))
	cache := newFakeUserCache()

	internal := NewCachedUserService(NewUserService(repo, alwaysUnrestrictedAccess{}, ""), cache)
	if _, err := internal.GetUser(ctx, userDetailTestID); err != nil {
		t.Fatal(err)
	}
	if _, ok := cache.GetUserDetail(ctx, userDetailTestID); !ok {
		t.Fatal("expected the full record to be cached")
	}

	customer := NewCachedUserService(NewUserService(repo, visCustomerScope(), ""), cache)
	_, err := customer.GetUser(ctx, userDetailTestID)
	var nf *apierror.NotFoundError
	if !errors.As(err, &nf) {
		t.Fatalf("customer read of a cached out-of-scope user: err = %v, want NotFoundError", err)
	}

	// The narrowed view a customer gets is never written back to the cache.
	shared := visRepo("john.roe@example.com", visAccess(visCallerProject, true), visAccess(visOtherProject, true))
	cache2 := newFakeUserCache()
	svc := NewCachedUserService(NewUserService(shared, visCustomerScope(), ""), cache2)
	if _, err := svc.GetUser(ctx, userDetailTestID); err != nil {
		t.Fatal(err)
	}
	cached, _ := cache2.GetUserDetail(ctx, userDetailTestID)
	if len(cached.ProjectAccess) != 2 {
		t.Errorf("cached projectAccess = %d rows, want the full 2", len(cached.ProjectAccess))
	}
	got, err := svc.GetUser(ctx, userDetailTestID)
	if err != nil || len(got.ProjectAccess) != 1 {
		t.Errorf("second (cached) read: err=%v projectAccess=%+v, want 1 shared project", err, got.ProjectAccess)
	}
}

func TestUserService_CreateUser_RequiresInternalCaller(t *testing.T) {
	req := domain.CreateUserRequest{FirstName: "Jane", LastName: "Doe", Email: "jane.doe@example.com"}
	ctx := contextWithUserIDToken(fakeJWTWithEmail(t, "caller@example.com"))
	created := false
	repo := stubUserRepo{createUser: func(_ context.Context, r domain.CreateUserRequest, _ string) (domain.User, error) {
		created = true
		return domain.User{ID: userDetailTestID, Email: r.Email}, nil
	}}

	t.Run("a customer caller is refused and nothing is written", func(t *testing.T) {
		_, err := NewUserService(repo, visCustomerScope(), "").CreateUser(ctx, req)
		var fe *apierror.ForbiddenError
		if !errors.As(err, &fe) {
			t.Fatalf("err = %v, want ForbiddenError", err)
		}
		if created {
			t.Error("repository was written to")
		}
	})

	t.Run("no access service fails closed", func(t *testing.T) {
		_, err := NewUserService(repo, nil, "").CreateUser(ctx, req)
		var fe *apierror.ForbiddenError
		if !errors.As(err, &fe) {
			t.Fatalf("err = %v, want ForbiddenError", err)
		}
		if created {
			t.Error("repository was written to")
		}
	})

	t.Run("an internal caller creates a user", func(t *testing.T) {
		if _, err := NewUserService(repo, alwaysUnrestrictedAccess{}, "").CreateUser(ctx, req); err != nil {
			t.Fatal(err)
		}
		if !created {
			t.Error("expected the user to be created")
		}
	})

	t.Run("first sign-in provisioning by the portal backend still works", func(t *testing.T) {
		created = false
		portalBackend := stubAccessServiceWithScope{scope: AccessScope{Unrestricted: true, HasInternalAccess: true, ViewerEmail: "new.engineer@wso2.com"}}
		provision := domain.CreateUserRequest{FirstName: "New", LastName: "Engineer", Email: "new.engineer@wso2.com", Roles: []domain.UserRole{"internal"}, SystemProvisioned: true}
		if _, err := NewUserService(repo, portalBackend, "").CreateUser(ctx, provision); err != nil {
			t.Fatal(err)
		}
		if !created {
			t.Error("expected the user to be created")
		}
	})
}

func TestCachedUserService_GetUser_NotFoundIsConstant(t *testing.T) {
	ctx := context.Background()
	upper := "AAAAAAAA-0000-4000-8000-0000000000AB"
	repo := visRepo("outside.person@example.com", visAccess(visOtherProject, true))
	svc := NewCachedUserService(NewUserService(repo, visCustomerScope(), ""), newFakeUserCache())
	for i := 0; i < 2; i++ { // second pass is served from the cache
		_, err := svc.GetUser(ctx, upper)
		if err == nil || err.Error() != "user not found" {
			t.Fatalf("pass %d: err = %v, want the constant message", i, err)
		}
	}
}
