export const mixedYaml = `mixed-port: 8888
dns:
  enable: true
proxies:
  - {name: One, type: vless, server: a.example.com, port: 443, uuid: 00000000-0000-4000-8000-000000000001, tls: true, servername: test.example.com, client-fingerprint: chrome, network: tcp, flow: "", udp: true, reality-opts: {public-key: example-key, short-id: 00123456}}
  - {name: Two, type: socks5, server: b.example.com, port: 1080, username: demo-socks, password: demo-password, udp: true}
  - {name: Three, type: vless, server: c.example.com, port: 443, uuid: 00000000-0000-4000-8000-000000000003, tls: true, servername: ws.example.com, network: ws, udp: true, ws-opts: {path: /demo, headers: {Host: ws.example.com, X-Demo: private-header}}}
  - {name: Four, type: http, server: d.example.com, port: 443, tls: true}
  - {name: Five, type: http, server: e.example.com, port: 8888, username: user, password: "pass", tls: false}
proxy-groups:
  - {name: Group, type: select, proxies: [One, Two, Three, Four, Five]}
rules:
  - MATCH,Group`
export const relayYaml = `proxies:
  - {name: Local, type: direct}
  - {name: Q, type: tuic, server: q.example.com, port: 443, uuid: 01234567-89ab-cdef-abcd-000000000001, password: fake-tuic-password, alpn: [h3], congestion-controller: bbr, udp-relay-mode: native, disable-sni: false, reduce-rtt: false, sni: q.example.com, skip-cert-verify: true}
  - {name: M, type: vmess, server: m.example.com, port: 443, uuid: 01234567-89ab-cdef-abcd-000000000002, tls: true, skip-cert-verify: true, network: raw, cipher: auto, alterId: 0}
  - {name: S, type: ss, server: s.example.com, port: 443, cipher: aes-256-gcm, password: fake-ss-password, tls: false, skip-cert-verify: true}
  - {name: H, type: http, server: h.example.com, port: 8080, dialer-proxy: Relay}
  - {name: V, type: vless, server: v.example.com, port: 443, uuid: 01234567-89ab-cdef-abcd-000000000003, network: raw, dialer-proxy: Relay}
proxy-groups:
  - {name: Relay, type: select, proxies: [Local, Q, M, S]}
  - {name: Exit, type: select, proxies: [H, V]}`

export const anyTlsYaml = `proxies:
  - {type: http, name: First, server: a.example.com, port: 80}
  - {type: socks5, name: Second, server: b.example.com, port: 1080}
  - {type: anytls, name: Third, server: c.example.com, port: 443, password: 001234, sni: cdn.example.com}
  - {type: anytls, name: Fourth, server: c.example.com, port: 443, password: 001234, sni: cdn.example.com, skip-cert-verify: true}
  - {type: http, name: Fifth, server: d.example.com, port: 8443, tls: true, username: sample, password: test-only, skip-cert-verify: true}`

const vless =
  'type: vless, server: demo.example.com, port: 443, uuid: 01234567-89ab-cdef-abcd-000000000001, tls: true, servername: demo.example.com'
export const vlessBatch = [
  'proxies:',
  ...Array.from(
    { length: 20 },
    (_, i) => '  - {name: Test' + i + ', type: http, server: test' + i + '.example.com, port: 80}',
  ),
  '  - {name: Explicit, ' + vless + ', skip-cert-verify: true}',
  '  - {name: Default, ' + vless + ', skip-cert-verify: false}',
].join('\n')
