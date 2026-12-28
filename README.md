# idrive7-twitch

Неофициальный клиент **Twitch** для штатного головного устройства **BMW iDrive 7 (MGU)** с русским интерфейсом, разделённым экраном **«Видео + живой чат» (`1280×720` + `640×720`)** и полноэкранным режимом **`1920×720`**.

## Возможности

- **Популярные эфиры** с переключателем **`RU` / `ВСЕ`** и превью-обложками.
- **Категории (игры)** с переходом в список активных стримов.
- **Избранное** (хранится локально на ГУ в `/var/opt/nnddd3-twitch/state/favorites.json`, живые каналы сверху, офлайн ниже, добавление по логину с экранной клавиатуры или кнопкой `★`).
- **Поиск** каналов и категорий без входа в аккаунт.
- **Живой чат Twitch (IRCv3)** справа от видео (цветные ники, полная кириллица и латиница, автообновление, переключение в полноэкранный режим одним нажатием).
- **Выбор качества на лету:** `720p60` (по умолчанию), `Источник` (H.264), `720p30`, `480p`, `360p`, `160p`, `Только звук`.
- **Видео и звук работают как на стоянке, так и в движении** (звук через `SmartXbar` CarLife source `287` → `MediaSink_Front` `1024`, переключение между эфирами кнопками на руле).
- **Прямое подключение** к серверам Twitch через `mgu-uplink` (без OAuth-логина и без внешнего прокси).

## Архитектура

Репозиторий следует формату **MGU Store** (`mgu-repo.json`, `schema: 1`):

1. **`apps/nnddd3_twitch/`** (MIT) — фронтенд-приложение OAP (Node.js 8), UI на `mgu-render/1` с кириллическим атласом (`kit/runtime/fonts/cyrillic.json`) и полноэкранным слоем `1920×720`.
2. **`native/nnddd3-twitch/`** (GPL-3.0-or-later) — системный сервис (`nnddd3-twitch.socket` / `nnddd3-twitch.service`):
   - `client.js` работает от интернет-UID **`13279`** через `mgu-uplink`: Twitch GraphQL (`streams`, `games`, `game`, `searchSuggestions`, `user`, `users`, `streamPlaybackAccessToken`), парсер Usher HLS (только `avc1`/H.264 и `audio_only`), живой HLS-ридер со скользящим окном, анонимный TLS-чат `irc.chat.twitch.tv:6697` и декодирование JPEG-обложек.
   - `tvh-player` (работает от `nobody` с группами `video`, `mgu_alsa`) декодирует MPEG-TS (H.264 + AAC) в кадровый файл `/dev/shm/mgu-video-nnddd3-twitch` (`MGVF` I420) и выводит звук в ALSA `plug:smartx:CarLifeMedia_CF_48_STEREO`.
3. **`native/tvh-player/`** — полный исходный код `tvh-player` (для соблюдения лицензии GPL-3.0).

## Установка через MGU Store

1. Убедитесь, что на ГУ установлены **`mgu-store`**, **`mgu-deploy >= 0.7.0`**, **`mgu-uplink >= 0.7.0`** и GPU-рендерер (**`mgu-render`** с поддержкой видео).
2. Создайте пустой репозиторий `nnddd3-web/idrive7-twitch` на GitHub и отправьте туда ветку `main`.
3. В машине откройте **Store → Источники → Добавить источник** и введите:
   ```text
   nnddd3-web/idrive7-twitch
   ```
   Выберите ветку **`main`**.
4. Установите приложение **Twitch** — `MGU Store` автоматически соберёт `nnddd3_twitch` на ГУ и установит системный сервис **`nnddd3-twitch`**.
5. При первом запуске, если появится сообщение об отсутствии доступа к сокету, один раз перезагрузите ГУ (чтобы обновилась группа сокета `/run/nnddd3-twitch.sock`).

## Локальная проверка и тесты

```bash
# Юнит- и интеграционные тесты на Node.js v8.17.0 (как в ГУ)
node tools/node8.js test/run.js

# Проверка живых серверов Twitch (GQL, Usher HLS, MPEG-TS 0x47, TLS IRC)
node test/live_smoke.js

# Генерация PNG-превью 1920x720 всех экранов
node tools/shots.js .cache/shots
```

## Лицензии

См. файлы [LICENSE](LICENSE), [NOTICE](NOTICE), `native/nnddd3-twitch/LICENSE` и `native/tvh-player/LICENSE`.
