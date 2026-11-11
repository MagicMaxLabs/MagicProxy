# Протокол расширение ↔ нативный хост

Транспорт — Chrome Native Messaging: каждое сообщение это
`[uint32 LE длина][UTF-8 JSON]`. Ограничение Chrome: сообщение хост→расширение
≤ 1 МБ.

## Запрос (расширение → хост)

```jsonc
{
  "id": "req-uuid",          // корреляционный id
  "type": "start",           // ping | version | start | stop | status | test | checkUpdate | updateCore | cancelUpdate
  "payload": { ... }         // зависит от type
}
```

## Ответ (хост → расширение)

```jsonc
{
  "id": "req-uuid",          // тот же id
  "ok": true,
  "result": { ... },         // при ok=true
  "error": "технический текст", // при ok=false
  "code": "core_start_failed" // стабильный код для локализации
}
```

## События (хост → расширение, без запроса)

```jsonc
{ "event": "log",   "payload": { "level": "info", "line": "..." } }
{ "event": "state", "payload": { "running": true, "port": 23808 } }
```

## Типы запросов

### `ping`
`payload: {}` → `result: { pong: true, coreUpdateApproved: false }`

`coreUpdateApproved` reflects the distribution policy of this host session.
The extension requires an explicit `true` from that session before pausing the
proxy or requesting `updateCore`.

### `version`
→ `result: { host: "0.1.0", singbox: "1.x.y" }`

### `start`
```jsonc
{
  "profile": { /* см. схему профиля ниже */ },
  "inbound": { "listen": "127.0.0.1", "port": 0 },   // 0 = автоподбор
  "routing": {
    "final": "proxy",                                  // proxy | direct
    "rules": [ { "domain_suffix": ["ru"], "outbound": "direct" } ]
  },
  "logLevel": "warn"
}
```
→ `result: { "listen": "127.0.0.1", "port": 23808, "socks": true, "http": true }`

### `stop`
`payload: {}` → `result: { stopped: true }`

### `status`
→ `result: { "running": true, "port": 23808, "uptimeSec": 42 }`

### `test`
`payload: { profile }` — валидация конфига через `sing-box check` (без запуска).
→ `result: { valid: true }` либо `ok:false, error`.

### `checkConnection`

`payload: { profile, activeOnly?: boolean }`. Компонент открывает фиксированный
HTTPS-адрес `https://api64.ipify.org/` через SOCKS5 проверяемого ядра. При совпадении
конфига используется живое ядро. Для остальных профилей создаётся временное ядро
на отдельном порту. `activeOnly: true` требует совпадения с живым подключением.
Результат содержит `{ ip, latencyMs }` или `{ code }`. Время охватывает HTTPS-запрос
и чтение ответа. Ошибка запроса к ipify сама по себе не устанавливает причину
сбоя. Результаты проверок не меняют настройки прокси, профили или состояние ядра.

### `checkUpdate`
Спрашивает GitHub о свежем релизе, но разрешает установку только версии,
зафиксированной в host policy вместе с SHA-256. Latest — информационное поле,
а `updateAvailable` сравнивает current с approved.
→ `result: { "current": "1.13.14", "latest": "1.14.2", "approved": "1.13.16", "updateAvailable": true, "downloadUrl": "…" }`

`policyReady` reports whether the pinned core is approved for distribution.
While security/runtime acceptance is pending, `policyReady:false` and
`updateAvailable:false` are returned without fetching upstream release metadata.
`updateCore` then fails with code `update_not_approved`. The historical version
shown in the example is currently blocked; development builds must not deliver it.

Legacy hosts report `current` and upstream `latest` without `approved` and
`policyReady`. Settings display those versions as installed and upstream.
The update button requires `policyReady: true`, `updateAvailable: true` and a
valid `approved` version distinct from the installed one.

### `updateCore`
Скачивает только одобренный официальный архив с проверкой SHA-256, размера,
единственного PE AMD64 executable и точной версии. Проверяет конфиг и пробный
SOCKS start отдельным процессом; сохраняет старый binary до успешного пробного
старта после замены. При отказе возвращает старый файл; при ошибке rollback
сообщает путь сохранённой резервной копии. Второй update получает update_busy.
Хост ограничивает операцию 12 минутами; клиент ждёт terminal result до 15 минут.
При ON worker сохраняет настройку прокси без DIRECT fallback и WebRTC-защиту;
после операции восстанавливает актуальное намерение и выбранный профиль.
→ `result: { "updated": true, "version": "1.13.16" }`

### `cancelUpdate`
Отменяет текущую host-scoped операцию; `result: { "cancelled": true }` подтверждает
запрос отмены, а terminal ответ исходного update подтверждает завершение/rollback.
User OFF снимает proxy сразу и ждёт этот terminal результат перед остановкой host.
EOF native messaging отменяет операцию и дожидается её перед cleanup.

`start` подтверждается после `check`, отсутствия early exit и SOCKS readiness
локального входа (deadline 5s). Это не проверка связи с внешним сервером.
`version` (5s), `check` (10s) и WireGuard DNS lookup (5s) имеют отдельные бюджеты;
блокирующие команды не занимают единственный цикл чтения ping/status.

## Схема нормализованного профиля

```jsonc
{
  "id": "uuid",
  "name": "My VLESS",
  // vless|vmess|trojan|shadowsocks|hysteria2|hysteria|tuic|anytls|wireguard|ssh|socks|http
  "type": "vless",
  "server": "example.com",
  "port": 443,

  // --- креды по типу ---
  "uuid": "…",             // vless, vmess, tuic
  "password": "…",         // trojan, shadowsocks, hysteria2, hysteria, tuic, anytls, socks/http, ssh
  "username": "…",         // socks/http, ssh (user)
  "method": "…",           // shadowsocks (напр. 2022-blake3-aes-128-gcm)
  "alterId": 0,            // vmess
  "flow": "xtls-rprx-vision", // vless
  "socksVersion": "5",     // socks: "5" (по умолчанию) | "4" | "4a"
  "privateKey": "…",       // ssh (PEM-ключ, альтернатива паролю)
  "hostKey": "…",          // ssh, ОБЯЗАТЕЛЕН: строка "ssh-ed25519 AAAA…" из
                           // независимо сверенного с владельцем ключа; ssh-keyscan сам по себе не доверие
                           // (иначе MITM забирает пароль)

  // --- TLS ---
  "tls": {
    "enabled": true,
    "serverName": "example.com",
    "insecure": false,
    "alpn": ["h2", "http/1.1"],
    "utls": { "enabled": true, "fingerprint": "chrome" },
    "reality": { "enabled": true, "publicKey": "…", "shortId": "…" }
  },

  // --- транспорт (v2ray-стиль) ---
  "transport": {
    "type": "ws",          // ws|grpc|http|httpupgrade|quic|""(tcp)
    "path": "/",
    "host": "cdn.example.com",
    "serviceName": "grpcsvc",
    "headers": { }
  },

  // --- прочее ---
  "hysteria2": { "upMbps": 50, "downMbps": 200, "obfs": { "type": "salamander", "password": "…" } },
  "hysteria1": { "upMbps": 100, "downMbps": 100, "obfs": "obfs-string", "authStr": "…" },
  "tuic": { "congestionControl": "bbr", "udpRelayMode": "native" },

  // --- wireguard (эмитится как endpoint sing-box) ---
  "wireguard": {
    "privateKey": "base64…",
    "peerPublicKey": "base64…",
    "preSharedKey": "base64…",     // опционально
    "localAddress": ["10.0.0.2/32"],
    "mtu": 1408,                     // опционально
    "reserved": [0, 0, 0]            // опционально (напр. для WARP)
  },

  // --- shadowtls (маскировка; type = внутренний протокол, обычно shadowsocks) ---
  // При наличии этого поля внутренний outbound теряет server/port/tls и ходит
  // через detour на отдельный shadowtls-outbound (он держит server/port + TLS).
  "shadowtls": {
    "version": 3,                    // 1 | 2 | 3 (по умолчанию 3)
    "password": "…"                  // обязателен для v2/v3
  }
}
```

Хост транслирует это в outbound sing-box. Незнакомые/пустые поля опускаются.
