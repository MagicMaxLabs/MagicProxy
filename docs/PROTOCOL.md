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
→ `result: { host: "0.4.1", engine: "MagicCore", singbox: "0.1.1" }`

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

При работающем ядре `traffic` передаёт `session`, `elapsedMs`, `downloadBytes` и `uploadBytes`. Расширение вычисляет скорости по двум последовательным замерам за один сеанс. При отсутствии замеров скорости недоступны.

### `test`
`payload: { profile }` — валидация конфига через `magicproxy-core.exe check -c config.json` (без запуска).
→ `result: { valid: true }` либо `ok:false, error`.

### `checkConnection`

`payload: { profile, activeOnly?: boolean, timeZone?: boolean }`. Компонент открывает фиксированный
HTTPS-адрес `https://api64.ipify.org/` через SOCKS5 проверяемого ядра. При совпадении
конфига используется живое ядро. Для остальных профилей создаётся временное ядро
на отдельном порту. `activeOnly: true` требует совпадения с живым подключением.
Результат содержит `{ ip, latencyMs }` или `{ code }`. Время охватывает HTTPS-запрос
и чтение ответа. Ошибка запроса к ipify сама по себе не устанавливает причину
сбоя. Результаты проверок не меняют настройки прокси, профили или состояние ядра.

`timeZone: true` требует живого ядра с подходящим конфигом и маршрутом. После
успешной проверки IP хост запрашивает у `ipwho.is` предполагаемый часовой пояс
этого IP через тот же SOCKS. При успехе он добавляет `timeZone` к ответу.
При отказе GeoIP ответ сохраняет IP и время запроса к ipify.

### Совместимость с предыдущими расширениями

`checkUpdate` возвращает `current`, `engine: "MagicCore"`, `policyReady: false` и `updateAvailable: false` без обращения к сети. `updateCore` отвечает ошибкой `update_not_approved`. `cancelUpdate` возвращает `cancelled: true`. Обновляется весь Windows-компонент.

В ответе `version` поле `singbox` хранит номер фактического ядра для старых клиентов. При отсутствии проверенного EXE оно равно `unavailable`.

### `networkAdapters`

Хост возвращает `names` со списком активных физических сетевых адаптеров и
`ethernet` с именем выбранного Ethernet или пустой строкой. В старых версиях
поле `ethernet` может отсутствовать. При отсутствии сохранённого выбора или
значении `null` расширение использует автоматический выбор. Пустая строка
в настройках означает явный выбор системного маршрута.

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

  // --- wireguard (эмитится как endpoint MagicCore) ---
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

Хост транслирует это в outbound MagicCore. Незнакомые/пустые поля опускаются.
