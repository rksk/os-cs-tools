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
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/wso2-open-operations/cs-tools/entity-service/internal/apierror"
	"github.com/wso2-open-operations/cs-tools/entity-service/internal/auth"
	"github.com/wso2-open-operations/cs-tools/entity-service/internal/repository"
	"github.com/wso2-open-operations/cs-tools/entity-service/internal/service"
)

// anonymousRoutes is the explicit allow-list of registered mux patterns that
// are served with no resolvable caller at all. Every other route on the main
// listener needs either a validated user token or an allow-listed internal
// client credential before its handler runs (see callerIdentityMiddleware).
//
// The list is deliberately tiny: the liveness probe is the only operation the
// published contract declares as needing no credential. Anything else that must
// accept an unauthenticated call belongs behind a dedicated component that
// authenticates it and forwards with a client credential, the way the GitHub
// delivery endpoint already works, not on this list.
var anonymousRoutes = map[string]bool{
	"GET /health": true,
}

// unprovisionedCallerRoutes are the only route patterns served to a caller the
// identity lookup refuses with Forbidden (a valid token for an email with no
// active user row yet, or one whose rows do not allow access). They are the
// routes a first-time caller uses on their own record: reading and updating
// their profile, and registering the project memberships they were invited to.
// Every other route refuses that caller with 403.
var unprovisionedCallerRoutes = map[string]bool{
	"GET /users/me":                       true,
	"PATCH /users/me":                     true,
	"POST /users/me/memberships/register": true,
}

// callerIdentityMiddleware resolves the caller's identity once per request
// (via the same AccessService.ResolveScope every scoped endpoint already
// calls), attaches it to the request context so repository.Scoped can read it
// without every service re-resolving it, and refuses the request outright when
// there is no caller to resolve. It wraps the mux itself, so it can ask which
// route a request matches before deciding anything.
//
// What it decides, in order:
//
//   - A request no registered route matches is handed straight to the mux,
//     which answers 404 or 405 itself. The status an unknown path or method
//     gets never changes, and no identity lookup is made for a request that
//     has no handler to reach.
//   - A route on the anonymous set (see anonymousRoutes) is served as-is.
//   - A request whose identity was never validated (auth.Middleware missing
//     from the chain, which routes.go never does) is refused with 503 rather
//     than served with nothing trustworthy to scope by.
//   - A request with neither a user token nor an allow-listed internal client
//     id (AccessService.ResolveScope's UnauthorizedError) is refused with 401
//     here, before any handler runs. A handler whose repository takes the raw
//     pool (no Scoped wrapper, no row-level policy) is therefore never
//     reached by an anonymous caller, however its repository is built.
//   - A caller the lookup refuses as Forbidden (a valid token whose email has
//     no active user row, or whose rows do not allow access) gets 403, except
//     on the routes in unprovisionedCallerRoutes, which serve a first-time
//     caller their own record and are reached with no identity attached. A
//     protected repository method reached that way returns
//     repository.ErrNoCallerIdentity, and the forced row-level policies on the
//     tables fail closed regardless of what Go does.
//   - A lookup that fails to answer is refused: 503 when the service reports
//     itself unavailable, 500 for any other error.
//
// A successful resolution is attached with repository.WithCallerIdentity, so
// ResolveScope's own cache check short-circuits for every service that calls
// it again on the same request.
func callerIdentityMiddleware(access service.AccessService, mux *http.ServeMux, anonymous map[string]bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, pattern := mux.Handler(r)
		if pattern == "" || anonymous[pattern] {
			mux.ServeHTTP(w, r)
			return
		}

		ctx := r.Context()
		if !auth.IdentityFromContext(ctx).Validated {
			apierror.WriteJSON(w, http.StatusServiceUnavailable,
				"results cannot be scoped to the caller: no verified identity on this request")
			return
		}

		// An account owner sees every project read only, but on a project
		// they are a contact of they act as a customer. So a write is resolved
		// as a customer scoped to their contact projects (writable there,
		// refused everywhere else); only a read keeps the view-all scope.
		if id := auth.IdentityFromContext(ctx); id.ViewAllReadOnly && !isReadRequest(r) {
			id.ViewAllReadOnly = false
			id.ScopeToMemberships = true
			ctx = auth.WithIdentity(ctx, id)
		}

		scope, err := access.ResolveScope(ctx)
		if err == nil {
			if scope.ReadOnly && !isReadRequest(r) {
				apierror.WriteJSON(w, http.StatusForbidden, "this view is read only")
				return
			}
			ctx = repository.WithCallerIdentity(ctx, scope)
			mux.ServeHTTP(w, r.WithContext(ctx))
			return
		}

		var fe *apierror.ForbiddenError
		switch {
		case errors.As(err, &fe) && unprovisionedCallerRoutes[pattern]:
			// A signed-in user with no active user row yet: served with no
			// identity attached, because these routes read or create that
			// caller's own record.
			mux.ServeHTTP(w, r.WithContext(ctx))
		case errors.As(err, &fe):
			apierror.WriteJSON(w, http.StatusForbidden, fe.Msg)
		case isUnauthorized(err):
			slog.WarnContext(ctx, "request refused: no resolvable caller", "route", pattern)
			apierror.WriteJSON(w, http.StatusUnauthorized, err.Error())
		default:
			var sue *apierror.ServiceUnavailableError
			if errors.As(err, &sue) {
				apierror.WriteJSON(w, http.StatusServiceUnavailable, sue.Msg)
				return
			}
			slog.ErrorContext(ctx, "caller lookup failed", "route", pattern, "err", sanitizeLog(err.Error())) // #nosec G706 error is sanitized
			apierror.WriteJSON(w, http.StatusInternalServerError, "internal server error")
		}
	})
}

// isUnauthorized reports whether err is AccessService.ResolveScope's "no user
// token and not an internal client" refusal.
func isUnauthorized(err error) bool {
	var ue *apierror.UnauthorizedError
	return errors.As(err, &ue)
}

// readOnlyPostSuffixes are the endings of POST routes that only read: the
// search-style routes take their filter in the body. Anything else that is not
// a GET is refused for a read-only caller, so a new write route is safe by default.
var readOnlyPostSuffixes = []string{"/search", "/search-all", "/aggregate", "/volume-trend"}

// readOnlyPostPaths are POST routes that only read and are matched exactly, not
// by suffix: POST /attachments/locate resolves a stored file's location so the
// backend can stream a download, and changes nothing. Upload and delete stay blocked.
var readOnlyPostPaths = []string{"/attachments/locate"}

// isReadRequest reports whether r cannot change anything, for a read-only caller.
// This is the early, clear refusal; the read-only transaction behind it is the
// guarantee (see repository.viewerProjectIDsStatement).
func isReadRequest(r *http.Request) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	case http.MethodPost:
		for _, path := range readOnlyPostPaths {
			if r.URL.Path == path {
				return true
			}
		}
		for _, suffix := range readOnlyPostSuffixes {
			if strings.HasSuffix(r.URL.Path, suffix) {
				return true
			}
		}
	}
	return false
}
