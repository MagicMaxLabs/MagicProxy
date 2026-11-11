# Разработка MagicProxy

Вспомогательные части проекта собраны здесь, чтобы корень оставался компактным.

| Папка | Назначение | Входит в Git |
|---|---|---|
| `scripts/` | Сборка, упаковка и проверки безопасности | Да |
| `tests/` | Автоматические проверки расширения и приложения | Да |
| `builds/` | Полученные ZIP и пробный установщик | Нет |
| `workspace/` | Планы, отчёты, локальные кандидаты и приватные материалы | Нет |

Команды из корня проекта:

```powershell
.\dev\scripts\build.ps1
node dev/tests/extension.test.mjs
.\dev\scripts\pack-extension.ps1
```

Эти команды собирают локальные файлы. Для пакетов Windows `0.3.0` используются
`build-core-candidate.ps1 -IncludeSource` и `prepare-windows-candidate.ps1`.
Параметры релизной сборки указаны в [workflow](../.github/workflows/release.yml).

Для проверки настоящих экранов с тестовыми ответами браузерного API:

```powershell
python dev/tests/ui_preview.py --port 8766
```

Открой `http://127.0.0.1:8766/src/popup/popup.html?theme=dark&state=on`.
Темы: `dark`, `light`, `system`; состояния: `on`, `off`, `error`, `empty`,
`lostOn`, `updateOn`, `updateOff`, `retry`. `long=1` задаёт длинное имя,
`lang=en` — английский интерфейс, `empty=1` — пустой список при любом состоянии,
`loseAfter=2` — потерю компонента после второго опроса состояния.
Настройки и первый запуск доступны по `/src/options/options.html` и
`/src/onboarding/onboarding.html`. Стенд слушает только localhost, не включает
настоящий прокси, не использует Native Messaging и не попадает в ZIP расширения.
Это проверка интеграции интерфейса, а не замена живой приёмки в Chrome/Edge.
