package main

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSubscriptionTransport(t *testing.T) {
	u, _ := endpoint("https://one.example.com:8443/sub?token=private#display")
	req, err := subscriptionRequest(context.Background(), u)
	if err != nil || !strings.HasPrefix(req.UserAgent(), "clash.meta ") || !strings.Contains(req.Header.Get("Accept"), "yaml") || req.URL.RawQuery != "token=private" || req.URL.Fragment != "" {
		t.Fatal("subscription negotiation or URL changed")
	}
	a, b := netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("8.8.8.8")
	for _, tc := range []struct {
		name  string
		ips   []netip.Addr
		first error
		calls int
		want  string
	}{
		{"next address", []netip.Addr{a, b}, io.EOF, 2, ""},
		{"HTTP/1.1 retry", []netip.Addr{a}, &net.OpError{Op: "read", Err: errors.New("private")}, 2, ""},
		{"valid response", []netip.Addr{a, b}, nil, 1, ""},
		{"bad certificate", []netip.Addr{a, b}, &tls.CertificateVerificationError{Err: errors.New("private")}, 1, "证书"},
		{"no private address", []netip.Addr{a, netip.MustParseAddr("127.0.0.1")}, nil, 0, "公网"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			resp, err := requestAddresses(context.Background(), u, tc.ips, func(_ context.Context, target *url.URL, ip netip.Addr, h2 bool) (*http.Response, error) {
				calls++
				if target != u || (calls == 1 && (!h2 || ip != a)) || (calls == 2 && (h2 != (len(tc.ips) > 1) || ip != tc.ips[len(tc.ips)-1])) {
					t.Fatal("wrong retry destination or transport")
				}
				if calls == 1 && tc.first != nil {
					return nil, tc.first
				}
				return &http.Response{StatusCode: 403, Body: http.NoBody}, nil
			})
			if calls != tc.calls || (tc.want == "" && (err != nil || resp == nil)) || (tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want))) {
				t.Fatalf("calls=%d, error=%v", calls, err)
			}
		})
	}
}

func TestConnectionMessages(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want string
	}{
		{context.DeadlineExceeded, "超时"},
		{tls.RecordHeaderError{Msg: "private"}, "端口"},
		{io.ErrUnexpectedEOF, "断开"},
		{&net.OpError{Op: "dial", Err: errors.New("private")}, "无法连接"},
		{errors.New("remote error: tls: private"), "握手"},
		{errors.New("private"), "响应"},
	} {
		msg := connectionError(tc.err).Error()
		if !strings.Contains(msg, tc.want) || strings.Contains(msg, "private") {
			t.Fatal(msg)
		}
	}
}

func TestRestrictions(t *testing.T) {
	for _, s := range []string{"127.0.0.1", "169.254.169.254", "10.1.2.3", "::1", "::ffff:192.168.0.1", "fc00::1", "100.64.0.1", "fe80::1", "192.0.2.2"} {
		if public(netip.MustParseAddr(s)) {
			t.Fatal(s)
		}
	}
	if !public(netip.MustParseAddr("1.1.1.1")) {
		t.Fatal("expected public address")
	}
	for _, s := range []string{"ftp://example.com", "http://example.com:0", "https://example.com:65536", "https://example.com:0", "https://user@example.com"} {
		if _, err := endpoint(s); err == nil {
			t.Fatal("invalid endpoint")
		}
	}
	if _, err := readBody(strings.NewReader(strings.Repeat("a", maxSize+1))); err == nil {
		t.Fatal("oversized body")
	}
	if s, err := readBody(strings.NewReader("valid")); err != nil || s != "valid" {
		t.Fatal("valid body")
	}
}
func TestLocal(t *testing.T) {
	origins, _ := parseOrigins("")
	handle := importer{origins: origins}.handle
	r := httptest.NewRequest("POST", "/api/v1/import", strings.NewReader(`{"url":"https://127.0.0.1/"}`))
	w := httptest.NewRecorder()
	handle(w, r)
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
	r.Header.Set("Origin", "http://127.0.0.1:5173")
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-FluxForge", "local")
	w = httptest.NewRecorder()
	handle(w, r)
	if w.Code != 422 {
		t.Fatal(w.Code)
	}
}

func TestExampleOrigin(t *testing.T) {
	origins, _ := parseOrigins("")
	handle := importer{origins: origins}.handle
	for origin, want := range map[string]int{
		"http://127.0.0.1:4186": 422,
		"http://127.0.0.1:4187": 403,
	} {
		r := httptest.NewRequest("POST", "/api/v1/import", strings.NewReader(`{"url":"https://127.0.0.1/"}`))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-FluxForge", "local")
		w := httptest.NewRecorder()
		handle(w, r)
		if w.Code != want {
			t.Fatalf("%s: got %d, want %d", origin, w.Code, want)
		}
	}
}

func TestDownload(t *testing.T) {
	for _, tc := range []struct {
		status     int
		body, want string
	}{
		{530, "error code: 1016 private-contents", "1016"},
		{530, "<span class=\"cf-error-code\">1033</span>", "1033"},
		{530, "private-contents", "HTTP 530"},
		{200, "<!doctype html><html>private-contents</html>", "网页"},
		{403, "private-contents", "403"},
	} {
		_, err := download(context.Background(), "https://example.com/test?token=private-contents", func(_ context.Context, u *url.URL) (*http.Response, error) {
			return &http.Response{StatusCode: tc.status, Header: http.Header{"Server": []string{"cloudflare"}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})
		if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "private-contents") {
			t.Fatal(tc.status, err)
		}
	}
}

func TestHTTPSubscription(t *testing.T) {
	origin, err := endpoint("http://example.com/sub#name")
	if err != nil || origin.Fragment != "" || origin.Scheme != "http" {
		t.Fatal("HTTP 地址识别失败")
	}
	for _, target := range []string{"/next", "http://other.example.com:8080/sub", "https://example.com/next"} {
		if _, err := redirectTarget(origin, target); err != nil {
			t.Fatal(err)
		}
	}
	// 测试端口、查询参数和协议，使用本机临时服务模拟来源。
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS != nil || r.RequestURI != "/sub?format=clash" {
			t.Error("请求地址或协议发生变化")
		}
		io.WriteString(w, "proxies: []")
	}))
	defer server.Close()
	body, err := download(context.Background(), server.URL+"/sub?format=clash#alias", func(ctx context.Context, u *url.URL) (*http.Response, error) {
		return requestAddress(ctx, u, netip.MustParseAddr("127.0.0.1"), true)
	})
	if err != nil || body != "proxies: []" {
		t.Fatal("HTTP 订阅读取失败", err)
	}
}

func TestRedirectValidation(t *testing.T) {
	origin, err := endpoint("https://one.example.com:8443/sub?token=test#alias")
	if err != nil || origin.Fragment != "" || origin.Port() != "8443" {
		t.Fatal("invalid original")
	}
	for _, bad := range []string{"http://other.example.com", "file:///a", "https://user@other.example.com", ""} {
		if _, err := redirectTarget(origin, bad); err == nil {
			t.Fatal("bad redirect accepted")
		}
	}
	calls := 0
	body, err := download(context.Background(), origin.String(), func(_ context.Context, u *url.URL) (*http.Response, error) {
		calls++
		if calls == 1 {
			return &http.Response{StatusCode: 302, Header: http.Header{"Location": []string{"https://other.example.com/result"}}, Body: http.NoBody}, nil
		}
		if u.RawQuery != "" || u.Host != "other.example.com" {
			t.Fatal("old query forwarded")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("proxies: []"))}, nil
	})
	if err != nil || calls != 2 || body != "proxies: []" {
		t.Fatal("redirect failed", err)
	}
	_, err = download(context.Background(), origin.String(), func(ctx context.Context, u *url.URL) (*http.Response, error) {
		if u.Hostname() == "127.0.0.1" {
			return requestSource(ctx, u)
		}
		return &http.Response{StatusCode: 301, Header: http.Header{"Location": []string{"https://127.0.0.1/"}}, Body: http.NoBody}, nil
	})
	if err == nil || !strings.Contains(err.Error(), "公网") {
		t.Fatal("private redirect not blocked")
	}
}

func TestDeploymentOrigins(t *testing.T) {
	origins, err := parseOrigins(" http://127.0.0.1:5173, https://forge.example.com ")
	if err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{"*", "null", "https://*.example.com", "ftp://example.com", "https://example.com/path", "https://example.com?x=1", "https://example.com#name", "https://user@example.com", "http://localhost:65536", "https://example.com,"} {
		if _, err := parseOrigins(invalid); err == nil {
			t.Fatalf("accepted invalid origin %q", invalid)
		}
	}
	handler := newRouter(origins, "")
	for origin, want := range map[string]int{
		"http://127.0.0.1:5173":                  422,
		"https://forge.example.com":              422,
		"http://127.0.0.1:4173":                  403,
		"https://forge.example.com.evil.example": 403,
		"https://forge.example.com:8443":         403,
		"":                                       403,
	} {
		r := httptest.NewRequest("POST", "/api/v1/import", strings.NewReader(`{"url":""}`))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-FluxForge", "local")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("origin %q: got %d, want %d", origin, w.Code, want)
		}
	}

	// A permitted origin still needs the application's JSON and request header.
	r := httptest.NewRequest("POST", "/api/v1/import", strings.NewReader(`{"url":""}`))
	r.Header.Set("Origin", "http://127.0.0.1:5173")
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatalf("missing X-FluxForge: got %d", w.Code)
	}
}

func TestDeploymentWeb(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>FluxForge</html>"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "sample.js"), []byte("console.log('FluxForge')"), 0600); err != nil {
		t.Fatal(err)
	}
	origins, _ := parseOrigins("http://127.0.0.1:5173")
	handler := newRouter(origins, dir)
	for _, tc := range []struct {
		path string
		code int
		body string
	}{
		{"/", 200, "FluxForge"},
		{"/sample.js", 200, "console.log"},
		{"/healthz", 200, "ok"},
		{"/api/v1/missing", 404, ""},
		{"/missing.js", 404, ""},
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", tc.path, nil))
		if w.Code != tc.code || !strings.Contains(w.Body.String(), tc.body) {
			t.Fatalf("%s: %d %s", tc.path, w.Code, w.Body.String())
		}
	}
	// The legacy importer-only process does not serve the editor.
	w := httptest.NewRecorder()
	newRouter(origins, "").ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 404 {
		t.Fatal(w.Code)
	}
}
