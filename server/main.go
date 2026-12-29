package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const maxSize = 1 << 20

var blocked = []string{
	"0.0.0.0/8", "100.64.0.0/10", "169.254.0.0/16", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24",
	"198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4",
	"2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20", "168.63.129.16/32",
}

func public(addr netip.Addr) bool {
	a := addr.Unmap()
	if !a.IsGlobalUnicast() || a.IsPrivate() || a.Zone() != "" {
		return false
	}
	if a.Is6() && !netip.MustParsePrefix("2000::/3").Contains(a) {
		return false
	}
	for _, raw := range blocked {
		if netip.MustParsePrefix(raw).Contains(a) {
			return false
		}
	}
	return true
}

func endpoint(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || strings.Contains(u.Hostname(), "%") || u.User != nil || strings.HasSuffix(u.Host, ":") {
		return nil, errors.New("请填写有效的 HTTP 或 HTTPS 订阅地址")
	}
	if p := u.Port(); p != "" {
		n, err := strconv.ParseUint(p, 10, 16)
		if err != nil || n == 0 {
			return nil, errors.New("订阅端口须为 1–65535")
		}
	}
	// Fragments such as a subscription display name never belong in the request.
	u.Fragment = ""
	u.RawFragment = ""
	return u, nil
}

func redirectTarget(from *url.URL, location string) (*url.URL, error) {
	next, err := from.Parse(location)
	if err != nil || location == "" {
		return nil, errors.New("来源返回无效的重定向地址")
	}
	if from.Scheme == "https" && next.Scheme == "http" {
		return nil, errors.New("来源从 HTTPS 跳转至 HTTP，已停止导入")
	}
	return endpoint(next.String())
}

func readBody(r io.Reader) (string, error) {
	b, err := io.ReadAll(io.LimitReader(r, maxSize+1))
	if err != nil {
		return "", errors.New("订阅内容未下载完整，请稍后重试")
	}
	if len(b) == 0 || len(b) > maxSize || !utf8.Valid(b) {
		return "", errors.New("来源需为非空 UTF-8 文本，最大 1 MiB")
	}
	return string(b), nil
}

type requestHop func(context.Context, *url.URL) (*http.Response, error)

func fetch(ctx context.Context, raw string) (string, error) {
	return download(ctx, raw, requestSource)
}

func download(ctx context.Context, raw string, request requestHop) (string, error) {
	u, err := endpoint(raw)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	for hop := 0; hop <= 3; hop++ {
		// Build a new request for each destination. Never forward Referer, cookies, or the old query.
		resp, err := request(ctx, u)
		if err != nil {
			return "", err
		}
		switch resp.StatusCode {
		case 301, 302, 303, 307, 308:
			resp.Body.Close()
			u, err = redirectTarget(u, resp.Header.Get("Location"))
			if err != nil {
				return "", err
			}
		case 200:
			defer resp.Body.Close()
			body, err := readBody(resp.Body)
			if err != nil {
				return "", err
			}
			normalized := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(body, "\ufeff")))
			if strings.HasPrefix(normalized, "<!doctype html") || strings.HasPrefix(normalized, "<html") {
				return "", errors.New("来源返回网页，请使用订阅下载地址，检查是否需要登录")
			}
			return body, nil
		default:
			defer resp.Body.Close()
			return "", sourceError(resp)
		}
	}
	return "", errors.New("重定向超过 3 次，请使用最终订阅地址")
}

func requestSource(ctx context.Context, u *url.URL) (*http.Response, error) {
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", u.Hostname())
	if err != nil || len(ips) == 0 {
		return nil, errors.New("无法解析来源地址")
	}
	return requestAddresses(ctx, u, ips, requestAddress)
}

type addressRequest func(context.Context, *url.URL, netip.Addr, bool) (*http.Response, error)

// A TCP connection can succeed and still fail during TLS or before the first
// response header. Only retry GETs that did not receive an HTTP response.
func requestAddresses(ctx context.Context, u *url.URL, ips []netip.Addr, request addressRequest) (*http.Response, error) {
	for _, ip := range ips {
		if !public(ip) {
			return nil, errors.New("仅允许公网来源")
		}
	}
	var last error
	var retry netip.Addr
	for _, ip := range ips[:min(4, len(ips))] {
		if ctx.Err() != nil {
			return nil, errors.New("连接订阅来源超时")
		}
		resp, err := request(ctx, u, ip, true)
		if err == nil {
			return resp, nil
		}
		last = err
		var cert *tls.CertificateVerificationError
		if errors.As(err, &cert) {
			return nil, connectionError(err)
		}
		if interrupted(err) {
			retry = ip
		}
	}
	// Retry a dropped connection once with HTTP/1.1, keeping TLS verification.
	if retry.IsValid() && ctx.Err() == nil {
		resp, err := request(ctx, u, retry, false)
		if err == nil {
			return resp, nil
		}
		last = err
	}
	return nil, connectionError(last)
}

func interrupted(err error) bool {
	var op *net.OpError
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
		(errors.As(err, &op) && !op.Timeout() && (op.Op == "read" || op.Op == "write"))
}

// Do not include native error strings: these can contain private URLs.
func connectionError(err error) error {
	var cert *tls.CertificateVerificationError
	var record tls.RecordHeaderError
	var network net.Error
	var op *net.OpError
	switch {
	case errors.As(err, &cert):
		return errors.New("来源证书验证失败，请核对域名和证书")
	case errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &network) && network.Timeout()):
		return errors.New("连接订阅来源超时，请检查本机网络或稍后重试")
	case errors.As(err, &record):
		return errors.New("来源端口未返回有效的 TLS 数据，请核对 HTTPS 端口")
	case interrupted(err):
		return errors.New("来源在返回数据前断开连接，请检查网络或尝试导入已下载的文件")
	case errors.As(err, &op) && op.Op == "dial":
		return errors.New("无法连接订阅服务器，请检查本机网络和来源端口")
	case err != nil && strings.Contains(err.Error(), "tls:"):
		return errors.New("与订阅来源的 TLS 握手失败，请核对域名和 HTTPS 服务")
	default:
		return errors.New("未收到有效的订阅响应，请重试或导入已下载的文件")
	}
}

func requestAddress(ctx context.Context, u *url.URL, ip netip.Addr, http2 bool) (*http.Response, error) {
	port := u.Port()
	if port == "" {
		port = "443"
		if u.Scheme == "http" {
			port = "80"
		}
	}
	// Dial only the verified addresses, while retaining the requested Host and TLS name.
	transport := &http.Transport{DisableKeepAlives: true, MaxResponseHeaderBytes: 32768,
		ForceAttemptHTTP2:   http2,
		TLSHandshakeTimeout: 4 * time.Second,
		TLSClientConfig:     &tls.Config{MinVersion: tls.VersionTLS12},
		DialContext: func(c context.Context, network, _ string) (net.Conn, error) {
			d := net.Dialer{Timeout: 4 * time.Second}
			return d.DialContext(c, network, net.JoinHostPort(ip.String(), port))
		},
	}
	req, err := subscriptionRequest(ctx, u)
	if err != nil {
		return nil, err
	}
	return transport.RoundTrip(req)
}

func subscriptionRequest(ctx context.Context, u *url.URL) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, errors.New("订阅地址无效")
	}
	// Some subscription providers negotiate the payload using the client family.
	req.Header.Set("User-Agent", "clash.meta FluxForge/0.2")
	req.Header.Set("Accept", "application/yaml, text/yaml, text/plain, application/json, */*;q=0.5")
	return req, nil
}

// Upstream HTML may include private URLs. Return only recognized status codes
// and local descriptions, never the response text or request URL.
var cfErrorCode = regexp.MustCompile(`(?i)(?:error(?:\s+code)?|cf-error-code|cf-code|["']code["'])[^0-9]{0,80}(1[0-9]{3})\b`)

func sourceError(resp *http.Response) error {
	status := resp.StatusCode
	if status == 530 {
		msg := "来源 HTTP 530，源站暂不可达"
		if strings.Contains(strings.ToLower(resp.Header.Get("Server")), "cloudflare") || resp.Header.Get("Cf-Ray") != "" {
			msg = "来源 HTTP 530，Cloudflare 无法连接源站"
			data, _ := io.ReadAll(io.LimitReader(resp.Body, 65536))
			match := cfErrorCode.FindSubmatch(data)
			if len(match) > 1 {
				switch code := string(match[1]); code {
				case "1016":
					msg = "来源 HTTP 530 · Cloudflare 1016，源站域名解析失败"
				case "1033":
					msg = "来源 HTTP 530 · Cloudflare 1033，源站隧道不可用"
				default:
					msg = "来源 HTTP 530 · Cloudflare " + code
				}
			}
		}
		return errors.New(msg + "，请稍后重试或联系订阅提供方")
	}
	if status == 401 || status == 403 {
		return fmt.Errorf("来源 HTTP %d，订阅被拒绝，请核对授权和有效期", status)
	}
	if status == 404 || status == 410 {
		return fmt.Errorf("来源 HTTP %d，订阅地址不存在或已失效", status)
	}
	if status == 429 {
		return errors.New("来源 HTTP 429，请稍后再试")
	}
	return fmt.Errorf("订阅来源返回 HTTP %d，请检查地址或联系提供方", status)
}

var slots = make(chan struct{}, 4)

type importer struct {
	origins map[string]struct{}
}

func (i importer) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if _, ok := i.origins[r.Header.Get("Origin")]; !ok {
		http.Error(w, "请从已配置的编辑器发起导入", 403)
		return
	}
	if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" || r.Header.Get("X-FluxForge") != "local" {
		http.Error(w, "请从已配置的编辑器发起导入", 403)
		return
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		http.Error(w, "导入繁忙，请稍后重试", 429)
		return
	}
	var in struct {
		URL string `json:"url"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&in) != nil {
		http.Error(w, "地址无效或过长", 400)
		return
	}
	data, err := fetch(r.Context(), strings.TrimSpace(in.URL))
	if err != nil {
		http.Error(w, err.Error(), 422)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	io.WriteString(w, data)
}

const defaultOrigins = "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4173,http://localhost:4173,http://127.0.0.1:4186"

// Only explicitly allowed browser origins may invoke the import API. Do not
// infer trust from a request's Host or accept wildcard origins.
func parseOrigins(raw string) (map[string]struct{}, error) {
	if strings.TrimSpace(raw) == "" {
		raw = defaultOrigins
	}
	origins := make(map[string]struct{})
	for _, part := range strings.Split(raw, ",") {
		origin := strings.TrimSpace(part)
		u, err := endpoint(origin)
		if err != nil || u.Path != "" || strings.ContainsAny(origin, "*?#") {
			return nil, errors.New("FLUXFORGE_ALLOWED_ORIGINS must contain exact HTTP(S) origins, without paths, wildcards, queries or fragments")
		}
		origins[origin] = struct{}{}
	}
	return origins, nil
}

func newRouter(origins map[string]struct{}, webRoot string) http.Handler {
	router := http.NewServeMux()
	router.HandleFunc("/api/v1/import", importer{origins: origins}.handle)
	router.Handle("/api/", http.NotFoundHandler())
	router.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, "ok\n")
	})
	if webRoot != "" {
		router.Handle("/", http.FileServerFS(os.DirFS(webRoot)))
	}
	return router
}

func main() {
	addr := strings.TrimSpace(os.Getenv("FLUXFORGE_LISTEN_ADDR"))
	if addr == "" {
		addr = "127.0.0.1:5197"
	}
	origins, err := parseOrigins(os.Getenv("FLUXFORGE_ALLOWED_ORIGINS"))
	if err != nil {
		log.Fatal(err)
	}
	webRoot := strings.TrimSpace(os.Getenv("FLUXFORGE_WEB_ROOT"))
	if webRoot != "" {
		if info, err := os.Stat(filepath.Join(webRoot, "index.html")); err != nil || !info.Mode().IsRegular() {
			log.Fatal("FLUXFORGE_WEB_ROOT must contain a built index.html")
		}
	}
	dir := os.Getenv("FLUXFORGE_DATA_DIR")
	if dir == "" {
		root, err := os.UserConfigDir()
		if err != nil {
			log.Fatal(err)
		}
		dir = filepath.Join(root, "FluxForge", "publications")
	}
	publications, err := openPublications(dir)
	if err != nil {
		log.Fatal(err)
	}
	router := http.NewServeMux()
	publications.routes(router, origins)
	router.Handle("/", newRouter(origins, webRoot))
	go publications.run()
	server := &http.Server{Addr: addr, Handler: router, ReadTimeout: 20 * time.Second, WriteTimeout: 150 * time.Second, IdleTimeout: 15 * time.Second, MaxHeaderBytes: 16384}
	log.Println("FluxForge listening on", server.Addr)
	log.Fatal(server.ListenAndServe())
}
