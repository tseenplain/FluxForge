package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type publicationInfo struct {
	Token     string    `json:"token"`
	Workspace string    `json:"workspace"`
	Title     string    `json:"title"`
	Output    string    `json:"output"`
	Name      string    `json:"name"`
	Format    string    `json:"format"`
	Count     int       `json:"count"`
	Minutes   int       `json:"minutes"`
	Remote    bool      `json:"remote"`
	Updated   time.Time `json:"updated"`
	Next      time.Time `json:"next"`
	Error     string    `json:"error,omitempty"`
}
type publication struct {
	publicationInfo
	Owner    string
	Snapshot json.RawMessage
	File     string
}
type publishRequest struct {
	Action, Owner, Workspace, Output, Token string
	Minutes                                 int
	Snapshot                                json.RawMessage
}
type publishStore struct {
	mu      sync.Mutex
	dir     string
	items   map[string]*publication
	busy    map[string]bool
	read    func(context.Context, string) (string, error)
	workers chan struct{}
}

func openPublications(dir string) (*publishStore, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	s := &publishStore{dir: dir, items: map[string]*publication{}, busy: map[string]bool{}, read: fetch, workers: make(chan struct{}, 2)}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, item := range entries {
		if item.IsDir() || !strings.HasSuffix(item.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, item.Name()))
		if err != nil {
			return nil, err
		}
		var p publication
		if json.Unmarshal(data, &p) != nil || p.Token+".json" != item.Name() || p.File == "" || p.Owner == "" {
			return nil, errors.New("订阅记录损坏，请检查发布目录")
		}
		s.items[p.Token] = &p
	}
	return s, nil
}

// 同目录临时写入成功后再替换，刷新失败时旧配置继续可读。调用者持有互斥锁。
func (s *publishStore) save(p *publication) error {
	f, err := os.CreateTemp(s.dir, ".saving-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(p)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), filepath.Join(s.dir, p.Token+".json")); err != nil {
		return err
	}
	s.items[p.Token] = p
	return nil
}

func schedule(p *publication) {
	p.Next = time.Time{}
	if p.Minutes > 0 {
		p.Next = time.Now().UTC().Add(time.Duration(p.Minutes) * time.Minute)
	}
}

func (s *publishStore) build(ctx context.Context, p *publication, refresh bool) error {
	select {
	case s.workers <- struct{}{}:
		defer func() { <-s.workers }()
	case <-ctx.Done():
		return errors.New("发布队列超时")
	}
	var spec struct {
		Graph  struct{ Title string }
		Output string
		Inputs []struct{ ID, Mode, Raw string }
	}
	if json.Unmarshal(p.Snapshot, &spec) != nil || spec.Output != p.Output || len(spec.Inputs) == 0 || len(spec.Inputs) > 200 {
		return errors.New("请检查工作流快照")
	}
	p.Title = spec.Graph.Title
	updates := map[string]string{}
	remote := false
	total := 0
	for _, input := range spec.Inputs {
		if input.Mode != "订阅链接" {
			continue
		}
		remote = true
		if !refresh {
			continue
		}
		text, err := s.read(ctx, input.Raw)
		if err != nil {
			return fmt.Errorf("来源刷新失败 · %w", err)
		}
		total += len(text)
		if total > 32<<20 {
			return errors.New("刷新数据超过 32 MiB")
		}
		updates[input.ID] = text
	}
	p.Remote = remote
	if !remote {
		p.Minutes = 0
	}
	payload, err := json.Marshal(map[string]any{"snapshot": p.Snapshot, "updates": updates})
	if err != nil {
		return err
	}
	renderCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(renderCtx, "node", "render.mjs")
	cmd.Stdin = bytes.NewReader(payload)
	data, err := cmd.Output()
	if err != nil {
		return errors.New("无法运行发布引擎，请检查 Node.js 24、render.mjs 和项目依赖")
	}
	var out struct {
		File, Format, Name, Error string
		Count                     int
		Snapshot                  json.RawMessage
	}
	if json.Unmarshal(data, &out) != nil {
		return errors.New("发布引擎返回异常")
	}
	if out.Error != "" {
		return errors.New(out.Error)
	}
	if out.Count < 1 || out.File == "" || len(out.Snapshot) == 0 {
		return errors.New("空配置不可发布")
	}
	p.Snapshot, p.File, p.Count, p.Format, p.Name = out.Snapshot, out.File, out.Count, out.Format, out.Name
	p.Updated = time.Now().UTC()
	p.Error = ""
	schedule(p)
	return nil
}

// 网络和转换在锁外运行。更新或撤销发生后，旧任务不可回写。
func (s *publishStore) refresh(ctx context.Context, old *publication) error {
	s.mu.Lock()
	if s.items[old.Token] != old || s.busy[old.Token] {
		s.mu.Unlock()
		return errors.New("订阅已变化或正在刷新")
	}
	s.busy[old.Token] = true
	s.mu.Unlock()
	next := *old
	err := s.build(ctx, &next, true)
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.busy, old.Token)
	if s.items[old.Token] != old {
		return errors.New("订阅已变化，刷新结果已丢弃")
	}
	if err != nil {
		next = *old
		next.Error = err.Error()
		schedule(&next)
	}
	if s.save(&next) != nil {
		return errors.New("无法保存订阅")
	}
	return err
}

func (s *publishStore) runDue(now time.Time) {
	s.mu.Lock()
	var due []*publication
	for _, p := range s.items {
		if !s.busy[p.Token] && !p.Next.IsZero() && !now.Before(p.Next) {
			due = append(due, p)
		}
	}
	s.mu.Unlock()
	for _, p := range due {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		_ = s.refresh(ctx, p)
		cancel()
	}
}
func (s *publishStore) run() {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	s.runDue(time.Now())
	for now := range ticker.C {
		s.runDue(now)
	}
}

func (s *publishStore) change(ctx context.Context, in publishRequest) error {
	if in.Action == "list" {
		return nil
	}
	if in.Minutes < 0 || in.Minutes > 10080 {
		return errors.New("刷新间隔应为 0 至 10080 分钟")
	}
	s.mu.Lock()
	old := s.items[in.Token]
	if in.Action == "publish" {
		if in.Output == "" || in.Workspace == "" {
			s.mu.Unlock()
			return errors.New("缺少工程或输出")
		}
		for _, p := range s.items {
			if p.Owner == in.Owner && p.Workspace == in.Workspace && p.Output == in.Output {
				old = p
				break
			}
		}
		if old != nil && (old.Owner != in.Owner || old.Output != in.Output || old.Workspace != in.Workspace) {
			s.mu.Unlock()
			return errors.New("订阅不匹配")
		}
		if in.Token != "" && (old == nil || old.Token != in.Token) {
			s.mu.Unlock()
			return errors.New("订阅已失效，请重新打开发布面板")
		}
		s.mu.Unlock()
		next := &publication{Owner: in.Owner, Snapshot: in.Snapshot, publicationInfo: publicationInfo{
			Workspace: in.Workspace, Output: in.Output, Minutes: in.Minutes, Token: rand.Text()}}
		if old != nil {
			next.Token = old.Token
		}
		if err := s.build(ctx, next, false); err != nil {
			return err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.items[next.Token] != old {
			return errors.New("订阅已变化，请重新发布")
		}
		if old == nil {
			for _, p := range s.items {
				if p.Owner == in.Owner && p.Workspace == in.Workspace && p.Output == in.Output {
					return errors.New("输出已发布，请刷新列表")
				}
			}
		}
		if s.save(next) != nil {
			return errors.New("发布存储写入失败")
		}
		return nil
	}
	if old == nil || old.Owner != in.Owner {
		s.mu.Unlock()
		return errors.New("未找到订阅")
	}
	if in.Action == "refresh" {
		s.mu.Unlock()
		return s.refresh(ctx, old)
	}
	defer s.mu.Unlock()
	switch in.Action {
	case "revoke":
		if os.Remove(filepath.Join(s.dir, old.Token+".json")) != nil {
			return errors.New("撤销失败")
		}
		delete(s.items, old.Token)
	case "schedule":
		if !old.Remote && in.Minutes > 0 {
			return errors.New("静态输入无需定时刷新")
		}
		next := *old
		next.Minutes = in.Minutes
		schedule(&next)
		if s.save(&next) != nil {
			return errors.New("保存失败")
		}
	default:
		return errors.New("未知订阅操作")
	}
	return nil
}
func (s *publishStore) routes(mux *http.ServeMux, origins map[string]struct{}) {
	mux.HandleFunc("POST /api/v1/publications", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if _, ok := origins[r.Header.Get("Origin")]; !ok || r.Header.Get("X-FluxForge") != "local" || r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, "请从已配置的编辑器操作", 403)
			return
		}
		var in publishRequest
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 48<<20)).Decode(&in) != nil || len(in.Owner) < 32 {
			http.Error(w, "请求无效或超过 48 MiB", 400)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
		defer cancel()
		err := s.change(ctx, in)
		s.mu.Lock()
		list := []publicationInfo{}
		for _, p := range s.items {
			if p.Owner == in.Owner {
				list = append(list, p.publicationInfo)
			}
		}
		s.mu.Unlock()
		message := ""
		if err != nil {
			message = err.Error()
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"items": list, "error": message})
	})
	mux.HandleFunc("GET /api/v1/sub/{token}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		s.mu.Lock()
		p := s.items[r.PathValue("token")]
		s.mu.Unlock()
		if p == nil {
			http.NotFound(w, r)
			return
		}
		mime, name := "application/yaml", "fluxforge.yaml"
		if p.Format == "Sing-box" {
			mime, name = "application/json", "fluxforge.json"
		}
		w.Header().Set("Content-Type", mime+"; charset=utf-8")
		w.Header().Set("Content-Disposition", "attachment; filename="+name)
		io.WriteString(w, p.File)
	})
}
