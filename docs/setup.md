# Развёртывание диспетчерской

Что нужно сделать один раз, чтобы сервис заработал. У каждого шага указано, кто его делает:
**владелец** — действия в кабинетах, которые нельзя сделать из сессии; **Claude** — остальное.

Секреты не записываются в репозиторий и не вставляются в чат: только в переменные Vercel,
в секреты Actions репозитория и в сетевые секреты окружений Claude.

Из чего состоит сервис: приложение на Vercel, база Postgres в Neon (бесплатный план), одно
приложение GitHub (и данные, и вход), бот Telegram. Supabase не используется: на бесплатном плане
у владельца заняты оба проекта.

## 1. Код в `main` (владелец мержит)

Vercel разворачивает ветку `main`. PR из рабочей ветки открывает Claude по просьбе владельца.

## 2. База (владелец)

1. Завести аккаунт на neon.tech, создать проект `warehouse` (регион поближе к Vercel, например
   Frankfurt).
2. Скопировать строку подключения **с пулером** (в ней хост вида `…-pooler.…neon.tech`) —
   это `DATABASE_URL`.

Таблицы создаёт сам сервис при первом тике (шаг 7): миграции лежат в коде
(`lib/store/migrations.ts`).

## 3. Сервис (Claude создаёт проект, владелец вставляет секреты)

Проект Vercel `warehouse` создан 2026-11-26, функции в регионе `fra1` (рядом с базой).
Адрес сервиса, дальше `<адрес>`: **https://warehouse-henna-pi.vercel.app**

Только этот адрес открыт наружу. Остальные адреса проекта (`warehouse-…-dkicekeepers-projects`)
закрыты входом Vercel, и вебхуки GitHub и Telegram до них не дойдут — указывать везде именно его.
Страницы Vercel прикрывает проверкой «человек ли это»; на `/api` она не действует.

Переменные окружения (Production), имена — как в `.env.example`:

| Переменная | Откуда | Кто |
|---|---|---|
| `PUBLIC_BASE_URL` | `<адрес>` без завершающего `/` | Claude |
| `OWNER_GITHUB_ID` | `11180079` (числовой id аккаунта `dkicekeeper`) | Claude |
| `NEXT_PUBLIC_TELEGRAM_BOT` | имя бота без `@` (шаг 5) | Claude |
| `DATABASE_URL` | шаг 2 | владелец |
| `SESSION_SECRET`, `CRON_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `GITHUB_WEBHOOK_SECRET` | четыре случайные строки: `openssl rand -hex 32` | владелец |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | шаг 4 | владелец |
| `TELEGRAM_BOT_TOKEN` | шаг 5 | владелец |

`GITHUB_APP_PRIVATE_KEY` — содержимое файла `.pem` целиком. После вставки — Redeploy.

## 4. Приложение GitHub (владелец)

Одно приложение и собирает данные, и впускает владельца. Settings → Developer settings →
GitHub Apps → New GitHub App:

- **Homepage URL:** `<адрес>`
- **Callback URL:** `<адрес>/auth/callback`
- **Request user authorization (OAuth) during installation:** выключено
- **Webhook URL:** `<адрес>/api/github/webhook`; **Webhook secret:** значение `GITHUB_WEBHOOK_SECRET`
- **Repository permissions:** Pull requests — Read-only; Contents — Read-only (документы `docs/`
  и стандарт репозиториев); Metadata — Read-only
- **Account permissions:** никаких (для входа достаточно публичного id аккаунта)
- **Subscribe to events:** Pull request, Push (по желанию ещё Repository: переименование
  репозитория применится сразу; без него его подхватит часовая сверка — по id репозитория).
  Остальные события сервис принимает и пропускает, не трогая базу
- **Where can this app be installed:** Only on this account

После создания: записать **App ID** и **Client ID**, сгенерировать **Client secret** и
**Private key** (скачается `.pem`). Install App → репозитории Warehouse, Tenra, tenra-assets,
Dalada, Platina, DesignKit, AutoParts4x4.

## 5. Telegram (владелец)

1. В `@BotFather`: `/newbot` → имя бота и токен.
2. Привязать вебхук:

   ```bash
   curl "https://api.telegram.org/bot<ТОКЕН_БОТА>/setWebhook" \
     --data-urlencode "url=<адрес>/api/telegram/webhook" \
     --data-urlencode "secret_token=<TELEGRAM_WEBHOOK_SECRET>" \
     --data-urlencode 'allowed_updates=["message"]'
   ```

## 6. Сессии Claude

Ничего не нужно: сессии и их просьбы ведёт Claude Duet, Warehouse их не принимает
([решение](decisions/2026-12-11-product-focus.md)).

## 7. Тик (владелец добавляет два секрета)

Сервис будит workflow `.github/workflows/tick.yml`, раз в час на `ubuntu-latest`.
В репозитории Warehouse → Settings → Secrets and variables → Actions добавить:

- `WAREHOUSE_URL` — `<адрес>`
- `CRON_TOKEN` — то же значение, что в Vercel

Затем Actions → Tick → Run workflow. Первый запуск создаёт таблицы. Проверка: страница
`<адрес>/settings` показывает «Сверка с GitHub: успешно … назад».

Расписание GitHub ненадёжно (в день запуска оно не сработало ни разу за первый час), поэтому
у сервиса есть ещё два источника времени: «пульс» — тик не чаще раза в час после вебхука или
запроса открытой панели, и cron Vercel дважды в сутки (03:01 и 13:01 UTC;
переменная `CRON_SECRET` в Vercel) ради утренней сводки в день без событий. На тарифе Hobby
Vercel вызывает cron в любую минуту указанного часа.

Какие часы на самом деле приходят, видно на странице `<адрес>/settings` в «Источниках данных»:
«Расписание GitHub Actions» отмечается тиком с `CRON_TOKEN`, «Cron Vercel (сводка)» — тиком с
`CRON_SECRET`. Журналы Vercel на Hobby хранятся час и без кодов ответа, так что это единственное
место, где виден приход cron. Если cron Vercel, уже приходивший, пропал больше чем на сутки,
панель предупреждает.

Следствия часового тика: Neon засыпает между тиками, а заметки, утренняя сводка и сверка с
GitHub опаздывают до часа. GitHub отключает расписание в репозитории, где 60 дней не было
коммитов; тогда на странице появится предупреждение «GitHub не сверялся больше трёх часов».

## Метрики (владелец кладёт ключи)

Страница «Метрики» и цифры в утренней сводке берут данные из трёх источников. Каждый подключается
отдельно: без ключей источник просто «не настроен», остальное работает. Ключи — в Vercel →
Settings → Environment Variables (Production), затем Redeploy. В чат и в репозиторий не вставлять.

**RevenueCat** (пробные, оплаты, подписки, MRR, выручка):

- `REVENUECAT_API_KEYS` — секретный ключ API **v2**: RevenueCat → проект → API keys → New secret
  key, версия V2, права на чтение «Charts & metrics» и «Project configuration» (без второго
  RevenueCat отвечает 403 на список проектов). Ключ v2 выдаётся на один проект; если
  проектов несколько, ключи через запятую. Ключ v1 из секретов Tenra не подходит: графиков в v1 нет.

**Продажи App Store** (новые и повторные загрузки по приложениям):

- `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` — ключ App Store Connect API с ролью **Sales**
  (или Finance, Admin): App Store Connect → Users and Access → Integrations → App Store Connect
  API. Подходит ключ из секретов Tenra, если у него эта роль и сохранился файл `.p8`. `ASC_KEY_P8`
  принимает содержимое файла как есть, в одну строку или в base64.
- `ASC_VENDOR_NUMBER` — номер поставщика: Payments and Financial Reports, вверху слева (тот же,
  что `ASC_VENDOR_NUMBER` в `appstore/asc.py` Tenra).

**Apple Ads** (показы, тапы, установки и траты по приложениям):

- `ADS_CLIENT_ID`, `ADS_TEAM_ID`, `ADS_KEY_ID`, `ADS_PRIVATE_KEY`, `ADS_ACCOUNT_ID` — те же
  значения, что в секретах Tenra для `ads.yml` (Apple Ads → Account Settings → API). Ключ — EC
  P-256 в PEM: **закрытый** ключ (`-----BEGIN EC PRIVATE KEY-----` или `-----BEGIN PRIVATE KEY-----`),
  а не открытый, который загружают в Apple Ads; иначе источник пишет «DECODER routines::unsupported».

Приложение относится к проекту по ссылке на App Store в паспорте репозитория (`links.store` в
`docs/project.md`); проект RevenueCat — по имени, другой выбирается в «Настройки» → «Метрики».
Сервис собирает каждый источник раз в сутки, первый раз за 180 дней (продажи — несколько тиков:
по 15 дней). Проверка: страница «Метрики» внизу пишет «собрано …» у каждого источника; ошибка
источника видна там же с кодом ответа.

## Отзывы и выпуски

Страница «Отзывы» и выпуски приложений (строка проекта, раздел «Выпуски» на странице проекта,
заметки в «Нужно от вас», недельный отчёт) читают App Store Connect тем же ключом, что продажи
(`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`; номер поставщика не нужен): отзывы раз в 6 часов,
версии и сборки TestFlight раз в час.

Какая роль нужна ключу:

- продажи (метрики) — **Sales**, Finance или Admin;
- отзывы — **App Manager**, Customer Support или Admin;
- версии и сборки — **App Manager**, Developer или Admin.

Проще всего один командный ключ с ролями **App Manager** и **Sales** (App Store Connect → Users and
Access → Integrations → App Store Connect API → Team Keys; в поле Access отметьте обе роли), или
ключ с ролью Admin. Ключу без нужной роли Apple ответит 403: страница «Отзывы» и «Настройки» →
«Источники данных» скажут, какой роли не хватает.

Приложения: отзывы — те, на чьи страницы App Store ссылаются паспорта (`links.store`); выпуски —
все приложения команды. Приложение относится к проекту по ссылке в паспорте, а то, которого ещё нет
в App Store, — по имени или bundle id, в которых есть имя проекта. Приложение без проекта названо в
«Источниках данных» («без проекта: …»).

## 8. Первый вход и приёмка (§6 спецификации)

1. Открыть `<адрес>` с телефона, войти через GitHub; в «Настройки» → «Получить код привязки» →
   отправить боту `/start <код>`.
2. Пуш в `docs/backlog/` основной ветки проекта → задача на странице «Задачи и планы» не позже
   чем через час.
3. Временно сменить секрет вебхука в приложении GitHub → предупреждение на главной не позже чем
   через час; вернуть.
4. `curl` без входа на `/`, `/api/board`, `/api/items/x` и на приёмники без подписи и токена —
   ни одного байта данных (это же проверяет `pnpm test:e2e`).

## Что не покрыто тестами до развёртывания

- Подключение к Neon через пулер (SQL и миграции проверены на настоящем Postgres 16 через тот
  же драйвер и в CI, но не на Neon).
- Вход через настоящий GitHub: обмен кода и чтение пользователя проверены на подставном GitHub.
