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
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
)

// internalServiceRoutes are routes with no customer-facing caller: they are
// called by the staff portal backend (with a staff user token) or by an
// allow-listed internal service client, and each is registered behind
// internalOnly in routes.go. The paths carry fictional ids.
var internalServiceRoutes = []struct{ method, path string }{
	{http.MethodPost, "/salesforce/events"},
	{http.MethodPost, "/event-publish-failures"},
	{http.MethodPost, "/event-publish-failures/search"},
	{http.MethodPost, "/event-publish-failures/00000000-0000-4000-8000-000000000001/resolve"},
	{http.MethodPost, "/scheduled-tasks/attempts"},
	{http.MethodPatch, "/scheduled-tasks/attempts/00000000-0000-4000-8000-000000000001"},
	{http.MethodGet, "/scheduled-tasks/attempts"},
	{http.MethodDelete, "/scheduled-tasks/attempts"},
	{http.MethodPost, "/alert-incident-mappings"},
	{http.MethodPost, "/alert-incident-mappings/lookup"},
	{http.MethodPost, "/outages"},
	{http.MethodPatch, "/outages/00000000-0000-4000-8000-000000000001"},
	{http.MethodPost, "/outages/00000000-0000-4000-8000-000000000001/communications"},
	{http.MethodPost, "/internal/cloud-status/sweep"},
	{http.MethodGet, "/internal/cloud-status/pending"},
	{http.MethodPost, "/internal/cloud-status/00000000-0000-4000-8000-000000000001/delivery"},
	{http.MethodPost, "/internal/cloud-status/00000000-0000-4000-8000-000000000001/claim"},
}

// TestInternalServiceRoutes_CallerKinds sends each route, through the real
// router, three kinds of caller: no credential (refused by the identity
// middleware with 401), a caller that is not internal (the portal backend's
// client id with no user token, which resolves to a refusal: 403) and an
// allow-listed internal client (past both gates; the handler then runs against
// a pool that points at nothing, so whatever it answers, it is not a refusal).
func TestInternalServiceRoutes_CallerKinds(t *testing.T) {
	router := newPortalWriteRouter(t, false)
	for _, rt := range internalServiceRoutes {
		t.Run(rt.method+" "+rt.path, func(t *testing.T) {
			send := func(clientID string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(rt.method, rt.path, strings.NewReader(`{}`))
				if clientID != "" {
					asClient(req, clientID)
				}
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				return rec
			}
			if rec := send(""); rec.Code != http.StatusUnauthorized {
				t.Errorf("no credential = %d (%s), want 401", rec.Code, strings.TrimSpace(rec.Body.String()))
			}
			if rec := send(testPortalClientID); rec.Code != http.StatusForbidden {
				t.Errorf("caller that is not internal = %d (%s), want 403", rec.Code, strings.TrimSpace(rec.Body.String()))
			}
			switch rec := send(testM2MClientID); rec.Code {
			case http.StatusUnauthorized, http.StatusForbidden:
				t.Errorf("internal client = %d (%s), want it past both gates", rec.Code, strings.TrimSpace(rec.Body.String()))
			case http.StatusNotFound, http.StatusMethodNotAllowed:
				t.Errorf("internal client = %d: the route is not registered in this router setup", rec.Code)
			}
		})
	}
}

// internalOnlyRegistrationRE captures the route pattern of a registration whose
// handler is wrapped in internalOnly or serviceOnly on the same statement.
var internalOnlyRegistrationRE = regexp.MustCompile(`mux\.HandleFunc\("([A-Z]+ /[^"]*)", (?:internalOnly|serviceOnly)\(`)

// TestInternalServiceRoutes_AreWrappedInRoutesGo pins the registrations
// themselves, so a route that is only present when optional configuration is
// set (and so unreachable in the router test above) cannot lose its wrapper
// unnoticed.
func TestInternalServiceRoutes_AreWrappedInRoutesGo(t *testing.T) {
	src, err := os.ReadFile("routes.go")
	if err != nil {
		t.Fatalf("read routes.go: %v", err)
	}
	wrapped := map[string]bool{}
	for _, m := range internalOnlyRegistrationRE.FindAllStringSubmatch(string(src), -1) {
		wrapped[m[1]] = true
	}
	for _, want := range []string{
		"POST /salesforce/events",
		"POST /event-publish-failures",
		"POST /event-publish-failures/search",
		"POST /event-publish-failures/{id}/resolve",
		"POST /scheduled-tasks/attempts",
		"PATCH /scheduled-tasks/attempts/{id}",
		"GET /scheduled-tasks/attempts",
		"DELETE /scheduled-tasks/attempts",
		"POST /alert-incident-mappings",
		"POST /alert-incident-mappings/lookup",
		"POST /outages",
		"PATCH /outages/{id}",
		"POST /outages/{id}/communications",
		"POST /internal/cloud-status/sweep",
		"GET /internal/cloud-status/pending",
		"POST /internal/cloud-status/{id}/delivery",
		"POST /internal/cloud-status/{id}/claim",
	} {
		if !wrapped[want] {
			t.Errorf("%s is not registered behind internalOnly in routes.go", want)
		}
	}
}
