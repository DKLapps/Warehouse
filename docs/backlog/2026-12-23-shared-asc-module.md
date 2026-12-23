---
status: idea
type: chore
priority: 3
size: l
created: 2026-12-23
updated: 2026-12-23
---
# Общий модуль App Store Connect для приложений

Работа с App Store Connect API написана четыре раза: Tenra `appstore/asc.py`, Dalada `appstore/`,
Platina `scripts/asc_metadata.py`, DesignKit `.github/scripts/asc.py`. Каждый проект обошёл свои
ловушки, общий список — в `standard/guides/release.md`. Одна копия (вход, повторы запросов, причина
отказа, отзыв сертификатов, отправка на проверку) могла бы лежать в Warehouse, а workflow
проектов скачивали бы её, как проверку стандарта.
