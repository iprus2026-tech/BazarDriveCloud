# Происхождение стандарта

## Закреплённые входы

Владелец принял **BD-LOCAL-CLOUD-HOSTING-STANDARD-01A-R1** с вердиктом **INDEPENDENT_STATIC_QA_PASS**. Это решение относится к статическому комплекту ниже. 01B переносит контракт, не открывает R2 и не повышает уровень доказательства до проверенного исполнения.

| Внешний пакет | SHA-256 точных байтов ZIP |
|---|---|
| `BD-LOCAL-CLOUD-HOSTING-STANDARD-01A-R1.zip` — самодостаточный источник | `3fcb27d8e9e3de084b9e1a0ce704f47c6bc12358446001db683a28ea3ca82ddc` |
| `BD-LOCAL-CLOUD-HOSTING-STANDARD-01A-R1-DELTA.zip` — только для replay поверх точного 01A | `f392e1e1ea8c1f36750189bd663d98af81ca7daae32cb88839a26a504fc3268f` |
| `BD-LOCAL-CLOUD-HOSTING-STANDARD-01A.zip` — основание delta | `909d6569d39ce9b4ec098d4d04f5f2c07f156243d7179ada58e9e649b1e822f0` |

**Как получить точную ссылку на исключённый файл:** получить у владельца полный R1 из внешнего Evidence, указанный выше, проверить SHA-256, открыть член ZIP по точному имени из таблицы ниже, проверить raw bytes по внутреннему `MANIFEST.sha256`. Сам manifest закреплён внешним хешем ZIP. Имена членов — не относительные пути в Git. Для старых VC источников ключ `archive + file` из `evidence/R1_INPUTS.json` определяет конкретный ZIP и SHA-256 выбранного файла; `AI_SECURITY_PARITY_MATRIX.tsv` указывает, какой член обосновывает конкретный AI-контроль. Для Git-источников та же запись содержит path/blob ID на [commit d773a46c3c1031e5c13b093ee0c2eab69f2454ec](https://github.com/iprus2026-tech/BazarDriveCloud/tree/d773a46c3c1031e5c13b093ee0c2eab69f2454ec), tree `949cc487bfb1facbbd8a52a9e9bc18ef4436cbe5`.

Принятая независимая QA R1 подтвердила 34/34 manifest полного R1, 31/31 delta, 20/20 исходного и replay 35/35 побайтно; 25/25 Git blobs, шесть оригинальных VC-архивов (332/332 manifest entries, 29/29 выбранных членов), предыдущие инфраструктурные пакеты 23/23 и 32/32, 106 внутренних ссылок. Это **результаты для входа R1**, а не результаты QA интеграции, замеры ресурсов или разрешения запуска. Ранний инфраструктурный аудит остаётся PARTIAL: полная прежняя pre-image известна лишь для 4/6, restore копии и before/after delta рабочей DB не подтверждены.

| Предшествующий инфраструктурный вход (не импортируется) | SHA-256 ZIP |
|---|---|
| Infrastructure Consolidation 01A | `3b54cea2842cfbf11400d73270d2561a05ee568d31ac68c33ca01d58ec88f7d2` |
| Earlier Reconciliation | `3e6c66cb32a9d61729c5cc09fac05a7dbcde97deaad600d9304a552b14e54914` |

## Перенос и исключения

| Члены полного R1 | Что сохранено / почему оригинал вне Git | Каноническое место |
|---|---|---|
| `HOSTING_RULES.md` | Нормы и предлагаемые механизмы HOST-01–20 | [Стандарт](README.md#обязательные-границы) |
| `ACCESS_MATRIX.md`, `TRUST_BOUNDARIES.md`, `NETWORK_ISOLATION_PLAN.md` | Разделение зон, principals и путей; история хоста и локальные endpoints не являются нормами | [Контуры](README.md), [доступ к выпуску](release-and-provider.md#от-сборщика-до-получателя), [агенты](agent-permissions.md) |
| `DEPLOY_CONTRACT.md`, `RECOVERY_RUNBOOK.md`, `SECRET_MANAGEMENT_POLICY.md`, `RESOURCE_BUDGET.md` | Допуск, отказ, recovery, поколения credentials и ограничения; прошлые замеры и рабочие процедуры остаются в R1 | [Выпуск и recovery](release-and-provider.md), [HOST](README.md), [пары](acceptance.md) |
| `HOSTING_REQUIREMENTS_DELTA.tsv`, `QA_FINDINGS_CLOSURE.tsv` | Ключи D01–D14 и документальное закрытие QA-HOST-01–07 / SUPP-OS, не техническая приёмка | [Индекс D](#индекс-дополнений) |
| `OBSERVABILITY_CONTRACT.md`, `COMMAND_CENTER_OBSERVABILITY_PLAN.md`, `PRODUCT_TELEMETRY_MATRIX.tsv` | Четыре канала, privacy, границы отказов, PT01–17 и предлагаемые SLI; не панель и не SDK | [D01–D04](observability.md) |
| `SERVERLESS_PARITY_CONTRACT.md`, `RELEASE_SECURITY_CONTRACT.md` | Release/instance/command-mode/Lockbox, digest, риски, admission и paid GO | [D05–D10](release-and-provider.md) |
| `MAESTRO_SECURITY_DELTA.md`, `AI_SECURITY_PARITY_MATRIX.tsv` | Нет транзитивных grants; 17 исходных пар сопоставлены с fake-target проверкой. Оригинальные VC артефакты не включены | [D11–D13 и AI-R01–17](agent-permissions.md) |
| `CLOUD_PARITY_MATRIX.tsv`, `YANDEX_CLOUD_REFERENCES.md`, `YANDEX_OFFICIAL_DOCS_DELTA.md` | P01–P26: локальный аналог не даёт cloud proof; Y01–Y29 — первичные источники R1, не повторный обзор | [D14](release-and-provider.md#d14), [ссылки Y](#первичные-источники-r1) |
| `ENFORCEMENT_TEST_MATRIX.md` | Пары T01–20, R01–09 и состав будущего обезличенного Evidence. [T14](acceptance.md#t14) уточнён по замечанию независимой QA-01 (01B-QA-R1) и отдельному решению владельца BD-LOCAL-CLOUD-HOSTING-STANDARD-01B-FIX-01: разделение дисков не доказывает доступность комплекта при полной потере хоста. Это уточнение критерия, а не побайтный перенос T14 из R1. | [Приёмка](acceptance.md) |
| `CANONICAL_PATH_PLAN.md`, `INFRASTRUCTURE_I1_I5_MAPPING.md`, `CONSOLIDATION_BACKLOG_UPDATED.md` | Место локального контракта, один источник gateway и порядок I1a→I5; остальная историческая очередь не новый backlog | [Граница staging](../../../README.md), [срезы](README.md#последовательность-внедрения) |
| `BASELINE.md`, `OWNER_DECISIONS.md` | Основание и предел принятого решения. Ресурсы, операторы, recovery, расходы и эксплуатация не утверждены этим переносом | [Назначение](README.md), [закреплённые входы](#закреплённые-входы) |
| `R1_CHANGELOG.md`, `HANDOFF.md` | История перехода 01A→R1 и передачи предыдущего задания. Не являются действующими нормами/очередным запросом GO | Только внешний R1 |
| `evidence/INPUTS.json`, `evidence/REFERENCES.json`, `evidence/VALIDATION.json` | Входы, справочные снимки и квитанции первоначального 01A. Не описывают проверку 01B | Только внешний R1 |
| `evidence/R1_INPUTS.json`, `evidence/R1_REFERENCES.json`, `evidence/R1_VALIDATION.json`, `MANIFEST.sha256` | Blob IDs, архивы, хеши выбранных членов и ссылок, статическая проверка R1 и точный перечень payload. Служебные записи не импортируются | Только внешний R1; [закреплённые входы](#закреплённые-входы) |

## Индекс дополнений

Точные строки `HOSTING_REQUIREMENTS_DELTA.tsv` задают связь с прежними HOST и исходной границей. В целевом разделе приведены связанные HOST; ссылки ниже ведут к дополнению и его положительному/отрицательному контролю. Все технические проверки — **NOT_RUN**.

| Дополнение | Замечание | Член R1 с деталями | Ссылки R1 на документы провайдера | Приёмка |
|---|---|---|---|---|
| [D01](observability.md#d01) | QA-HOST-01 | `OBSERVABILITY_CONTRACT.md` | Y01, Y02, Y03, Y04, Y05 | [R01±](acceptance.md#r01) |
| [D02](observability.md#d02) | QA-HOST-01 | `OBSERVABILITY_CONTRACT.md` | Y04, Y05, Y26 | [R01±](acceptance.md#r01) |
| [D03](observability.md#d03) | QA-HOST-01 | `OBSERVABILITY_CONTRACT.md` | Y03, Y26 | [R01±](acceptance.md#r01) |
| [D04](observability.md#d04) | QA-HOST-01 | `COMMAND_CENTER_OBSERVABILITY_PLAN.md` | Y03, Y04, Y26 | [R02±](acceptance.md#r02) |
| [D05](release-and-provider.md#d05) | QA-HOST-02 | `SERVERLESS_PARITY_CONTRACT.md` | Y06, Y08 | [R03±](acceptance.md#r03) |
| [D06](release-and-provider.md#d06) | QA-HOST-02 | `SERVERLESS_PARITY_CONTRACT.md` | Y06, Y07, Y10, Y11, Y12 | [R03±](acceptance.md#r03) |
| [D07](release-and-provider.md#d07) | QA-HOST-03 | `SERVERLESS_PARITY_CONTRACT.md` | Y06, Y07, Y09, Y10 | [R04±](acceptance.md#r04) |
| [D08](release-and-provider.md#d08) | QA-HOST-04 | `SECRET_MANAGEMENT_POLICY.md` | Y13, Y14, Y15, Y16, Y17, Y18, Y19, Y20 | [R05±](acceptance.md#r05) |
| [D09](release-and-provider.md#d09) | QA-HOST-05 | `RELEASE_SECURITY_CONTRACT.md` | Y21, Y22, Y25, Y26 | [R06±](acceptance.md#r06) |
| [D10](release-and-provider.md#d10) | QA-HOST-06 | `RESOURCE_BUDGET.md` | Y22, Y23, Y24 | [R07±](acceptance.md#r07) |
| [D11](agent-permissions.md#d11) | QA-HOST-07 | `AI_SECURITY_PARITY_MATRIX.tsv` | Y26, Y27 | [R08±](acceptance.md#r08) |
| [D12](agent-permissions.md#d12) | QA-HOST-07 | `MAESTRO_SECURITY_DELTA.md` | Y18, Y26, Y27 | [R08±](acceptance.md#r08) |
| [D13](agent-permissions.md#d13) | QA-HOST-07 | `MAESTRO_SECURITY_DELTA.md` | Y26, Y27 | [R08±](acceptance.md#r08) |
| [D14](release-and-provider.md#d14) | SUPP-OS | `YANDEX_OFFICIAL_DOCS_DELTA.md` | Y28, Y29 | [R09±](acceptance.md#r09) |

## Первичные источники R1

Идентификаторы и URL перенесены из `YANDEX_OFFICIAL_DOCS_DELTA.md`. Снимок R1 не устанавливает текущий тариф, доступность в аккаунте или фактическое исполнение функций. Для локального контракта не требуется доступ к облаку.

- Y01: [Закрытие сервиса Yandex Monitoring](https://yandex.cloud/ru/docs/monitoring/sunset)
- Y02: [Миграция с Cloud Logging на Monium](https://yandex.cloud/ru/docs/logging/migration-to-monium)
- Y03: [О платформе Monium](https://yandex.cloud/ru/docs/monium/overview)
- Y04: [Особенности OTLP в Monium](https://yandex.cloud/ru/docs/monium/collector/otlp-protocol)
- Y05: [Передача данных через OpenTelemetry Collector](https://yandex.cloud/ru/docs/monium/collector/opentelemetry)
- Y06: [Контейнер](https://yandex.cloud/ru/docs/serverless-containers/concepts/container)
- Y07: [Среда выполнения](https://yandex.cloud/ru/docs/serverless-containers/concepts/runtime)
- Y08: [Сделать ревизию активной](https://yandex.cloud/ru/docs/serverless-containers/operations/activate-revision)
- Y09: [Изменить режим работы контейнера](https://yandex.cloud/ru/docs/serverless-containers/operations/update-runtime)
- Y10: [Квоты и лимиты Serverless Containers](https://yandex.cloud/ru/docs/serverless-containers/concepts/limits)
- Y11: [Долгоживущие контейнеры](https://yandex.cloud/ru/docs/serverless-containers/concepts/long-lived-containers)
- Y12: [Уведомления о завершении выполнения контейнера](https://yandex.cloud/ru/docs/serverless-containers/concepts/termination-notifications)
- Y13: [Передать секреты Yandex Lockbox в контейнер](https://yandex.cloud/ru/docs/serverless-containers/operations/lockbox-secret-transmit)
- Y14: [Передать секрет в Yandex Serverless Containers](https://yandex.cloud/ru/docs/lockbox/operations/serverless/containers)
- Y15: [Интеграция с сервисами Yandex Cloud](https://yandex.cloud/ru/docs/lockbox/concepts/services)
- Y16: [Секреты в Yandex Lockbox](https://yandex.cloud/ru/docs/lockbox/concepts/secret)
- Y17: [Управление доступом в Yandex Lockbox](https://yandex.cloud/ru/docs/lockbox/security/index)
- Y18: [IAM, сеть, шифрование, секреты и аудит](https://yandex.cloud/ru/docs/security/standard-ai/iam-network-crypto-secrets-audit)
- Y19: [Стадии готовности сервисов](https://yandex.cloud/ru/docs/overview/concepts/launch-stages)
- Y20: [История изменений в Yandex Serverless Containers](https://yandex.cloud/ru/docs/serverless-containers/release-notes)
- Y21: [Сканер уязвимостей](https://yandex.cloud/ru/docs/container-registry/concepts/vulnerability-scanner)
- Y22: [Правила тарификации для Container Registry](https://yandex.cloud/ru/docs/container-registry/pricing)
- Y23: [Бюджет](https://yandex.cloud/ru/docs/billing/concepts/budget)
- Y24: [Квоты и лимиты для сервисов Yandex Cloud](https://yandex.cloud/ru/docs/overview/concepts/quotas-limits)
- Y25: [Стандарт по защите облачной инфраструктуры Yandex Cloud, версия 1.4.4](https://yandex.cloud/ru/docs/security/standard/all)
- Y26: [Стандарт безопасности для внедрения и эксплуатации ИИ-систем в Yandex Cloud, версия 1.0.0](https://yandex.cloud/ru/docs/security/standard-ai/all)
- Y27: [Агенты, инструменты, MCP и агентный RAG](https://yandex.cloud/ru/docs/security/standard-ai/agents-tools-mcp)
- Y28: [Object Storage API, REST совместимый с Amazon S3: PutObject](https://yandex.cloud/ru/docs/storage/s3/api-ref/object/upload)
- Y29: [Условия](https://yandex.cloud/ru/docs/storage/s3/api-ref/policy/conditions)

[Канонические правила агентской работы](../../../../../AGENTS.md) и [BD-DOCS-056](../../../../../docs-site/docs/governance/agent-reference.md) определяют порядок изменения репозитория. [BD-DOCS-043](../../../../../docs-site/docs/processes/backend-staging-container-runbook.md), [BD-DOCS-047](../../../../../docs-site/docs/decisions/backend-staging-provider-pivot-yandex-cloud.md) и [BD-DOCS-048](../../../../../docs-site/docs/decisions/backend-staging-yandex-remote-state-validation-plan.md) остаются источниками облачных критериев. Ни один из них этим переносом не изменяется.
