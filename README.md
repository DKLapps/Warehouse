# Warehouse

Сервис одного владельца для ведения всех его проектов ([Tenra](https://github.com/DKLapps/Tenra),
[Dalada](https://github.com/DKLapps/Dalada), [Platina](https://github.com/DKLapps/Platina),
[DesignKit](https://github.com/DKLapps/DesignKit), [Baja.kz](https://github.com/DKLapps/Baja.kz)) и
стандарт, по которому они устроены.

- **Сервис**: закрытая страница и бот Telegram. Показывает, что ждёт владельца, задачи и планы из
  `docs/` репозиториев, выпуски, отзывы и оценки App Store, рекламу, подписки и выручку; записывает
  идеи задачами; по пятницам присылает итоги недели. Next.js на Vercel, Postgres в Neon.
- **Стандарт**: каталог [standard/](standard/). Общие правила —
  [гайдлайны](standard/guides/README.md); проверка документов, шаблон нового проекта и блок правил
  для `CLAUDE.md` лежат рядом. Проекты берут его workflow `standard.yml`.

Сессии Claude сервис не отслеживает ([решение](docs/decisions/2026-12-11-product-focus.md)).

Дальше: [паспорт](docs/project.md), [дорожная карта](docs/roadmap.md),
[все документы](docs/README.md), [как развернуть](docs/setup.md), [правила для агентов и
команды](CLAUDE.md).

Код открыт; данные и секреты — нет.
