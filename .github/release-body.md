## Расширение для Chrome, Edge и Brave

> **MagicProxy 0.4.x несовместим с 0.3.x и более ранними версиями.** Обновите обе части до 0.4.1. Нужны и Windows-компонент, и расширение браузера.

Если вы открыли эту страницу из установщика 0.4.1, Windows-компонент уже установлен. Для установки из ZIP скачайте [MagicProxy-Extension-0.4.1.zip](https://github.com/MagicMaxLabs/MagicProxy/releases/download/v0.4.1/MagicProxy-Extension-0.4.1.zip).

- **Обновляете расширение из ZIP?** Замените файлы в прежней папке и нажмите кнопку перезагрузки на карточке MagicProxy. Не удаляйте расширение, чтобы сохранить подключения.
- **Пользуетесь Chrome Web Store?** Дождитесь версии 0.4.1 в магазине и обновите Windows-компонент до той же версии. Не устанавливайте вторую копию в этот профиль.
- **Устанавливаете впервые?** Распакуйте ZIP в постоянную папку. Откройте `chrome://extensions`, `edge://extensions` или `brave://extensions`, включите "Режим разработчика", нажмите "Загрузить распакованное" и выберите папку с `manifest.json`.

Включайте прокси после обновления обеих частей. Если профилей браузера несколько, проверьте версию расширения в каждом из них.

## Что изменилось

- **Добавилась настройка часового пояса.** В разделе "Диагностика" можно выбрать пояс вручную или подобрать его по выходному IP. Для сайтов в Chrome смена пояса пока работает в тестовом режиме.
- Установщик открывает эту страницу. Расширение можно скачать отдельно от переносимого комплекта.
- В режиме "Авто" MagicProxy выбирает активный Ethernet для поддерживаемых подключений. При отсутствии Ethernet, а также для QUIC, WireGuard и ShadowTLS остаётся системный маршрут.
- Пока прокси включён, MagicProxy по умолчанию проверяет выходной IP через api64.ipify.org примерно раз в две минуты. В "Подключениях" проверку можно отключить. Ранее сохранённые настройки остаются в силе.

## Windows x64

[MagicProxy-Setup-0.4.1.exe](https://github.com/MagicMaxLabs/MagicProxy/releases/download/v0.4.1/MagicProxy-Setup-0.4.1.exe) включает MagicCore 0.1.1. Перед обновлением выключите прокси во всех профилях и закройте браузеры. Установщик без цифровой подписи. Для переносимой установки есть `MagicProxy-windows-amd64-0.4.1.zip`. Суммы всех трёх файлов в `SHA256SUMS.txt`.

[Инструкция](https://github.com/MagicMaxLabs/MagicProxy/blob/v0.4.1/docs/USER-GUIDE-RU.md) · [Что изменилось с 0.3.0](https://github.com/MagicMaxLabs/MagicProxy/blob/v0.4.1/docs/CHANGELOG.md)

## English

> **MagicProxy 0.4.x is incompatible with 0.3.x and earlier releases.** Upgrade both the Windows companion and the browser extension to 0.4.1 before turning the proxy back on. If you installed from the Chrome Web Store, wait for the matching store update.

Install the Windows companion, then extract **MagicProxy-Extension-0.4.1.zip** to a permanent folder. Enable Developer mode in your browser's extensions page and select **Load unpacked**. Choose the folder containing `manifest.json`. For an existing unpacked installation, replace the files in place and reload the extension. Store updates ship separately.

**Time zone settings** in Diagnostics let you choose a zone manually or get a suggestion based on the proxy exit IP. Applying it to websites in Chrome is experimental.

Automatic mode prefers active Ethernet where supported. Background IP checks through api64.ipify.org are on by default while connected. You can disable them under Connections. Existing preferences are preserved. You need your own proxy server.
