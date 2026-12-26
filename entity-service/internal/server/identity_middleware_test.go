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
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/wso2-open-operations/cs-tools/entity-service/internal/apierror"
	"github.com/wso2-open-operations/cs-tools/entity-service/internal/auth"
	"github.com/wso2-open-operations/cs-tools/entity-service/internal/repository"
	"github.com/wso2-open-operations/cs-tools/entity-service/internal/service"
)

// stubAccess answers ResolveScope with a fixed scope or error; every other method of
// the interface is left nil (a call would panic, which these tests never make).
type stubAccess struct {
	service.AccessService
	scope service.AccessScope
	err   error
}

func (s stubAccess) ResolveScope(context.Context) (service.AccessScope, error) {
	return s.scope, s.err
}

// validatedRequest builds a request carrying an identity the auth middleware
// accepted, which is what callerIdentityMiddleware requires before it resolves
// anything.
func validatedRequest(method, path string, id auth.Identity) *http.Request {
	id.Validated = true
	req := httptest.NewRequest(method, path, nil)
	return req.WithContext(auth.WithIdentity(req.Context(), id))
}

// gateFor wraps next in callerIdentityMiddleware over a mux that routes every
// path to next, so any path the test sends matches a registered pattern.
func gateFor(access service.AccessService, next http.Handler) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/", next)
	return callerIdentityMiddleware(access, mux, anonymousRoutes)
}

// run sends one request through callerIdentityMiddleware and reports what the next
// handler saw in its context.
func runIdentityMiddleware(t *testing.T, access service.AccessService) (scope repository.SearchScope, attached, called bool) {
	t.Helper()
	next := http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		called = true
		scope, attached = repository.CallerIdentityFromContext(r.Context())
	})
	gateFor(access, next).ServeHTTP(httptest.NewRecorder(), validatedRequest(http.MethodGet, "/", auth.Identity{}))
	return scope, attached, called
}

// The customer view of the data source that talks to the previous system directly (a customer never gets New, Assess or
// Authorize change requests) is decided from the scope this middleware attaches, and the
// router tests of that rule run without a database, where a customer's scope can never
// be resolved at all (a customer is then the caller with nothing attached). The case
// where a customer's scope IS resolved (a deployment of that data source that also has a
// database to look the user up in) is this one: the middleware must hand the scope on
// exactly as resolved, restricted stays restricted.
func TestCallerIdentityMiddleware_AResolvedCustomerScopeStaysRestricted(t *testing.T) {
	want := service.AccessScope{ViewerEmail: "dana@customer.example", ProjectIDs: []string{"00000000-0000-4000-8000-000000000001"}}

	got, attached, called := runIdentityMiddleware(t, stubAccess{scope: want})

	if !called {
		t.Fatal("the next handler was not called")
	}
	if !attached {
		t.Fatal("a resolved scope was not attached to the context")
	}
	if got.Unrestricted {
		t.Error("a customer's scope came out unrestricted: every customer would get the staff view of change requests on the data source that talks to the previous system directly")
	}
	if got.ViewerEmail != want.ViewerEmail || !slices.Equal(got.ProjectIDs, want.ProjectIDs) {
		t.Errorf("scope = %+v, want %+v", got, want)
	}
}

func TestCallerIdentityMiddleware_AResolvedStaffScopeStaysUnrestricted(t *testing.T) {
	got, attached, _ := runIdentityMiddleware(t, stubAccess{scope: service.AccessScope{Unrestricted: true, HasInternalAccess: true}})

	if !attached || !got.Unrestricted || !got.HasInternalAccess {
		t.Errorf("scope = %+v (attached %v), want the unrestricted staff scope as resolved", got, attached)
	}
}

// A caller the lookup refuses as Forbidden (a valid token with no active user row)
// is refused on every route except the ones that serve a first-time caller their
// own record, which are reached with nothing attached.
func TestCallerIdentityMiddleware_ForbiddenCallerOnlyReachesTheAllowList(t *testing.T) {
	forbidden := stubAccess{err: &apierror.ForbiddenError{Msg: "no access for this user"}}

	t.Run("a route outside the allow-list is refused with 403", func(t *testing.T) {
		called := false
		next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true })
		rec := httptest.NewRecorder()
		gateFor(forbidden, next).ServeHTTP(rec, validatedRequest(http.MethodPost, "/cases", auth.Identity{UserEmail: "new.user@example.com"}))
		if rec.Code != http.StatusForbidden || called {
			t.Errorf("status = %d, handler called = %v, want 403 and no call", rec.Code, called)
		}
	})

	t.Run("every allow-listed route passes with nothing attached", func(t *testing.T) {
		for pattern := range unprovisionedCallerRoutes {
			method, path, _ := strings.Cut(pattern, " ")
			var called, attached bool
			mux := http.NewServeMux()
			mux.HandleFunc(pattern, func(_ http.ResponseWriter, r *http.Request) {
				called = true
				_, attached = repository.CallerIdentityFromContext(r.Context())
			})
			rec := httptest.NewRecorder()
			callerIdentityMiddleware(forbidden, mux, anonymousRoutes).
				ServeHTTP(rec, validatedRequest(method, path, auth.Identity{UserEmail: "new.user@example.com"}))
			if !called || attached || rec.Code != http.StatusOK {
				t.Errorf("%s: status = %d, called = %v, attached = %v, want a pass with nothing attached", pattern, rec.Code, called, attached)
			}
		}
	})

	t.Run("the allow-list is exactly the caller's own record routes", func(t *testing.T) {
		want := []string{"GET /users/me", "PATCH /users/me", "POST /users/me/memberships/register"}
		got := make([]string, 0, len(unprovisionedCallerRoutes))
		for pattern := range unprovisionedCallerRoutes {
			got = append(got, pattern)
		}
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("unprovisionedCallerRoutes = %v, want %v", got, want)
		}
	})
}

// A lookup that fails to answer is refused, never passed through: 503 when the
// service reports itself unavailable, 500 for any other error, on every route
// including the allow-listed ones.
func TestCallerIdentityMiddleware_LookupFailureIsRefused(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want int
	}{
		{"unavailable", &apierror.ServiceUnavailableError{Msg: "lookup unavailable"}, http.StatusServiceUnavailable},
		{"other error", errors.New("connection reset"), http.StatusInternalServerError},
	} {
		for _, path := range []string{"/cases", "/users/me"} {
			called := false
			next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true })
			rec := httptest.NewRecorder()
			gateFor(stubAccess{err: tc.err}, next).ServeHTTP(rec, validatedRequest(http.MethodGet, path, auth.Identity{UserEmail: "a@example.com"}))
			if rec.Code != tc.want || called {
				t.Errorf("%s %s: status = %d, handler called = %v, want %d and no call", tc.name, path, rec.Code, called, tc.want)
			}
		}
	}
}

// A request with no user token and no allow-listed client id has no caller at
// all: it is refused before any handler runs.
func TestCallerIdentityMiddleware_NoResolvableCallerIs401(t *testing.T) {
	called := false
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true })
	rec := httptest.NewRecorder()
	gateFor(stubAccess{err: &apierror.UnauthorizedError{Msg: "a user token is required"}}, next).
		ServeHTTP(rec, validatedRequest(http.MethodPost, "/cases", auth.Identity{}))

	if rec.Code != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", rec.Code)
	}
	if called {
		t.Error("the handler ran for a request with no resolvable caller")
	}
}

// A request whose identity was never validated is refused with 503, and the
// resolver is not even consulted.
func TestCallerIdentityMiddleware_UnvalidatedIdentityIs503(t *testing.T) {
	called := false
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true })
	rec := httptest.NewRecorder()
	// stubAccess would resolve a staff scope; the refusal must come first.
	gateFor(stubAccess{scope: service.AccessScope{Unrestricted: true}}, next).
		ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/cases", nil))

	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want 503", rec.Code)
	}
	if called {
		t.Error("the handler ran for a request whose identity was never validated")
	}
}

// The anonymous allow-list is exactly the liveness probe; it is served with no
// identity at all, and a request that matches no route keeps the mux's own 404.
func TestCallerIdentityMiddleware_AnonymousRoutesAndUnknownPaths(t *testing.T) {
	if len(anonymousRoutes) != 1 || !anonymousRoutes["GET /health"] {
		t.Fatalf("anonymousRoutes = %v, want exactly GET /health", anonymousRoutes)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("POST /cases", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	gate := callerIdentityMiddleware(stubAccess{err: &apierror.UnauthorizedError{Msg: "no caller"}}, mux, anonymousRoutes)

	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/health", http.StatusOK},
		{http.MethodGet, "/nowhere", http.StatusNotFound},
		{http.MethodGet, "/cases", http.StatusMethodNotAllowed},
		{http.MethodPost, "/cases", http.StatusUnauthorized},
		{http.MethodPost, "/health", http.StatusMethodNotAllowed},
	} {
		rec := httptest.NewRecorder()
		gate.ServeHTTP(rec, validatedRequest(tc.method, tc.path, auth.Identity{}))
		if rec.Code != tc.want {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
	}
}

// A validated staff caller passes and the handler sees the resolved scope.
func TestCallerIdentityMiddleware_ValidIdentityPasses(t *testing.T) {
	called := false
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		if _, ok := repository.CallerIdentityFromContext(r.Context()); !ok {
			t.Error("the resolved scope was not attached")
		}
	})
	rec := httptest.NewRecorder()
	gateFor(stubAccess{scope: service.AccessScope{Unrestricted: true}}, next).
		ServeHTTP(rec, validatedRequest(http.MethodPost, "/cases", auth.Identity{UserEmail: "staff@example.com"}))
	if !called || rec.Code != http.StatusOK {
		t.Errorf("status = %d, handler called = %v, want it to pass", rec.Code, called)
	}
}

// A read-only caller (an account owner's "owned" view) may read but not change: a
// request that is not a read is refused before any handler runs, and a read
// goes through with the scope attached.
func TestCallerIdentityMiddleware_ReadOnlyCallerMayOnlyRead(t *testing.T) {
	access := stubAccess{scope: service.AccessScope{ReadOnly: true, ProjectIDs: []string{"p1"}}}
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/cases/1", http.StatusOK},
		{http.MethodPost, "/cases/search", http.StatusOK},
		{http.MethodPost, "/projects/aggregate", http.StatusOK},
		{http.MethodPost, "/cases/volume-trend", http.StatusOK},
		{http.MethodPost, "/attachments/locate", http.StatusOK},
		{http.MethodPost, "/attachments/upload", http.StatusForbidden},
		{http.MethodPost, "/attachments/delete", http.StatusForbidden},
		{http.MethodPost, "/cases", http.StatusForbidden},
		{http.MethodPost, "/cases/1/comments", http.StatusForbidden},
		{http.MethodPatch, "/cases/1", http.StatusForbidden},
		{http.MethodPut, "/cases/1", http.StatusForbidden},
		{http.MethodDelete, "/cases/1", http.StatusForbidden},
	} {
		called := false
		next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true })
		rec := httptest.NewRecorder()
		gateFor(access, next).ServeHTTP(rec, validatedRequest(tc.method, tc.path, auth.Identity{}))
		if rec.Code != tc.want {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
		if called != (tc.want == http.StatusOK) {
			t.Errorf("%s %s: handler called = %v", tc.method, tc.path, called)
		}
	}
}

// Everyone else is untouched: only a ReadOnly scope is limited to reads.
func TestCallerIdentityMiddleware_OtherCallersMayWrite(t *testing.T) {
	for name, scope := range map[string]service.AccessScope{
		"customer": {ViewerEmail: "a@customer.example", ProjectIDs: []string{"p1"}},
		"staff":    {Unrestricted: true},
	} {
		called := false
		next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true })
		rec := httptest.NewRecorder()
		gateFor(stubAccess{scope: scope}, next).ServeHTTP(rec, validatedRequest(http.MethodPost, "/cases", auth.Identity{}))
		if !called || rec.Code != http.StatusOK {
			t.Errorf("%s: POST /cases = %d, handler called = %v, want it to pass", name, rec.Code, called)
		}
	}
}

// An account owner's view-all header applies to reads only: a write is resolved
// as a customer scoped to the caller's contact projects, so they can act on a
// project they are a contact of and nowhere else.
func TestCallerIdentityMiddleware_OwnerWriteResolvesAsCustomer(t *testing.T) {
	for _, tc := range []struct {
		method, path               string
		wantReadOnly, wantMemberOf bool
	}{
		{http.MethodGet, "/cases/1", true, false},
		{http.MethodPost, "/cases/search", true, false},
		{http.MethodPatch, "/cases/1", false, true},
		{http.MethodPost, "/cases/1/comments", false, true},
	} {
		var got auth.Identity
		access := identityEchoAccess{got: &got}
		next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})
		req := validatedRequest(tc.method, tc.path, auth.Identity{ViewAllReadOnly: true})
		gateFor(access, next).ServeHTTP(httptest.NewRecorder(), req)
		if got.ViewAllReadOnly != tc.wantReadOnly || got.ScopeToMemberships != tc.wantMemberOf {
			t.Errorf("%s %s: identity viewAllReadOnly=%v scopeToMemberships=%v, want %v/%v",
				tc.method, tc.path, got.ViewAllReadOnly, got.ScopeToMemberships, tc.wantReadOnly, tc.wantMemberOf)
		}
	}
}

// identityEchoAccess records the identity ResolveScope was asked about.
type identityEchoAccess struct {
	service.AccessService
	got *auth.Identity
}

func (s identityEchoAccess) ResolveScope(ctx context.Context) (service.AccessScope, error) {
	*s.got = auth.IdentityFromContext(ctx)
	return service.AccessScope{}, nil
}
