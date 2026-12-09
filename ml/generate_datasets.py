"""Generate balanced bilingual RU+EN datasets for Smart Tab Topics & FunctionGemma 270M."""

import json
import os
import random

SEED = 42

CATEGORIES = [
    "dev_code",
    "ai_research",
    "work_comms",
    "shopping",
    "media_social",
    "finance",
    "hardware_3d",
    "news_reading",
]

TOPIC_DOMAINS = {
    "dev_code": [
        "github.com", "gitlab.com", "stackoverflow.com", "pkg.go.dev",
        "developer.mozilla.org", "npmjs.com", "crates.io", "docs.python.org",
        "kubernetes.io", "localhost", "127.0.0.1", "vercel.com", "docker.com",
    ],
    "ai_research": [
        "huggingface.co", "arxiv.org", "colab.research.google.com",
        "gemini.google.com", "chatgpt.com", "claude.ai", "openreview.net",
        "kaggle.com", "pytorch.org", "onnxruntime.ai", "paperswithcode.com",
    ],
    "work_comms": [
        "mail.google.com", "calendar.google.com", "meet.google.com", "slack.com",
        "teams.microsoft.com", "jira.atlassian.com", "linear.app", "notion.so",
        "docs.google.com", "outlook.live.com", "proton.me", "zoom.us",
    ],
    "shopping": [
        "amazon.com", "amazon.de", "aliexpress.com", "ebay.com", "ozon.ru",
        "wildberries.ru", "allegro.pl", "pigu.lt", "varle.lt", "ikea.com",
        "etsy.com", "bestbuy.com",
    ],
    "media_social": [
        "youtube.com", "twitch.tv", "spotify.com", "music.youtube.com",
        "netflix.com", "reddit.com", "x.com", "instagram.com", "tiktok.com",
        "web.telegram.org", "discord.com", "vk.com", "kinopoisk.ru",
    ],
    "finance": [
        "revolut.com", "wise.com", "binance.com", "coinbase.com",
        "tradingview.com", "paypal.com", "stripe.com", "bloomberg.com",
        "finance.yahoo.com", "seb.lt", "swedbank.lt", "tinkoff.ru",
    ],
    "hardware_3d": [
        "printables.com", "makerworld.com", "thingiverse.com", "thangs.com",
        "klipper3d.org", "wiki.creality.com", "autodesk.com", "pcbway.com",
        "jlcpcb.com", "aliexpress.com", "digikey.com", "mouser.com",
    ],
    "news_reading": [
        "news.ycombinator.com", "habr.com", "medium.com", "substack.com",
        "bbc.com", "reuters.com", "theverge.com", "arstechnica.com",
        "en.wikipedia.org", "ru.wikipedia.org", "techcrunch.com", "meduza.io",
    ],
}

TOPIC_SNIPPETS = {
    "dev_code": [
        ("pull 482", "Fix goroutine leak in HTTP bridge"),
        ("issues 19", "TypeError cannot read properties of undefined in MV3 worker"),
        ("docs webgpu", "WebGPU compute shaders & buffer mapping MDN"),
        ("repo actions", "CI workflow failing on golangci-lint v2"),
        ("blob main src", "Refactor adapter pattern for storage repository"),
        ("questions 78123", "How to bundle ONNX Runtime Web WASM with esbuild"),
        ("stdlib sync", "sync.Pool benchmarks and memory allocation in Go"),
        ("api v2", "Docker Compose multi-stage build optimization"),
        ("tree main", "Разбор утечек памяти в Chrome Extension Service Worker"),
        ("commit 9a1f", "Паттерны конкурентности в Go: errgroup и контекст"),
        ("console debug", "Настройка TypeScript ESM модулей в Node 24"),
        ("swagger ui", "REST API Swagger спецификация и автогенерация"),
    ],
    "ai_research": [
        ("models onnx", "functiongemma-270m-it ONNX q4f16 weights"),
        ("abs 2503", "LoRA Fine-Tuning of Small Language Models for Tool Calling"),
        ("datasets sft", "Multilingual instruction dataset for intent routing"),
        ("notebook", "Colab A100 QLoRA training & ONNX quantization pipeline"),
        ("chat", "Сравнение квантизации INT4 vs FP16 для браузерного инференса"),
        ("papers", "Трансформеры для классификации коротких заголовков на русском"),
        ("docs peft", "PEFT LoRA target modules q_proj v_proj gate_proj"),
        ("hub", "cointegrated/rubert-tiny2 sentence embeddings benchmark"),
        ("learn", "PyTorch dynamic quantization to uint8 for ONNX Runtime"),
        ("blog", "Запуск локальных нейросетей через WebGPU в Chrome"),
        ("guide", "Sliding window attention in Gemma 3 architecture"),
        ("eval", "Как посчитать F1 score и матрицу ошибок для классификатора"),
    ],
    "work_comms": [
        ("mail u 0 inbox", "Inbox (12) - Quarterly architecture review invite"),
        ("calendar r week", "Sprint Planning & Demo Call - Google Calendar"),
        ("document d", "Product Roadmap Q4 & Engineering Milestones"),
        ("browse ENG-412", "ENG-412: Migrate authentication tokens to OAuth2 PKCE"),
        ("channels general", "Slack | #backend-alerts deployment checklist"),
        ("wiki team", "Onboarding guide and repository conventions"),
        ("mail inbox", "Входящие: согласование контракта и счетов на этой неделе"),
        ("meet", "Ежедневный созвон команды разработки 10:30"),
        ("notes", "Заметки со встречи по релизу мобильного приложения"),
        ("tasks", "Личный трекер задач и приоритеты на спринт"),
        ("spreadsheet", "План отпусков команды и график дежурств"),
        ("inbox", "Отправленные письма: резюме и ответ рекрутеру"),
    ],
    "shopping": [
        ("dp B09V3", "Mechanical Keyboard Keycaps PBT Cherry Profile - Buy Now"),
        ("item 100500", "M3 Brass Heat Set Inserts Kit 300pcs Free Shipping"),
        ("cart checkout", "Your Shopping Cart (3 items) - Checkout & Delivery"),
        ("product usb", "GaN 100W USB-C Charger Fast Charging Adapter Price"),
        ("p winter jacket", "Зимняя куртка мужская отзывы и сравнение цен"),
        ("catalog", "Купить беспроводные наушники со скидкой и доставкой"),
        ("orders list", "Мои заказы: отслеживание посылки и статус доставки"),
        ("wishlist", "Список желаний: монитор 27 дюймов IPS 4K"),
        ("promo sale", "Черная пятница скидки на электронику и гаджеты"),
        ("category tools", "Набор отверток для точной электроники цена"),
        ("offer", "Кроссовки для бега обзор размеров и скидка 20%"),
        ("store", "Эргономичное кресло для работы за компьютером купить"),
    ],
    "media_social": [
        ("watch v", "Lo-fi hip hop radio - beats to relax/study to live"),
        ("playlist", "Synthwave & Cyberpunk Mix 2026 - YouTube Music"),
        ("r programming", "Reddit: Show off your minimal terminal setup"),
        ("channel", "Live Stream Gaming Finals Championship - Twitch"),
        ("feed", "Лента новостей друзей и подписки - мессенджер"),
        ("movie 4921", "Лучшие научно-фантастические сериалы рейтинг и трейлер"),
        ("track", "Подкаст про путешествия и жизнь в Европе выпуск 45"),
        ("shorts", "Смешные видео с котами и музыкальные клипы"),
        ("stream", "Прямой эфир: концерт и обзор музыкальных альбомов"),
        ("messages", "Личные чаты и обсуждение планов на выходные"),
        ("album", "Новый альбом любимой группы слушать онлайн"),
        ("community", "Обсуждение фильмов и обзоры новинок кино"),
    ],
    "finance": [
        ("accounts eur", "EUR Main Account Balance & Monthly Card Statement"),
        ("chart BTCUSDT", "BTCUSDT Perpetual Futures 4H Chart - TradingView"),
        ("transfers", "International SEPA Wire Transfer & Exchange Rates"),
        ("dashboard", "Stripe Payouts, Invoices & Tax Summary 2026"),
        ("tax report", "Калькулятор налогов и декларирование доходов ИП"),
        ("credit compare", "Различия кредитных продуктов: процентные ставки и анализ"),
        ("portfolio", "Инвестиционный портфель: акции ETF и дивиденды"),
        ("banking", "Выписка по банковской карте и кешбэк за месяц"),
        ("budget", "Семейный бюджет таблица расходов и накоплений"),
        ("rates", "Курс евро к доллару на сегодня и прогноз рынка"),
        ("crypto", "Криптовалютный кошелек: история транзакций и стейкинг"),
        ("mortgage", "Расчет ипотеки и условия рефинансирования банка"),
    ],
    "hardware_3d": [
        ("model 84210", "Creality K1C Cable Chain & Lid Riser STL Download"),
        ("docs resonance", "Klipper Input Shaper ADXL345 Calibration Guide"),
        ("projects enclosure", "Parametric Fusion 360 Snap-Fit Enclosure for ESP32"),
        ("part st25r3916", "NFC Transceiver IC Datasheet & SPI Pinout - DigiKey"),
        ("filament petg", "Профиль печати PETG температура сопла и стола 3D принтер"),
        ("slicer profile", "Настройка OrcaSlicer ретракты и скорость для K1C"),
        ("pcb order", "Изготовление печатной платы Gerber файлы SMD монтаж"),
        ("step model", "Крепление вентилятора 4010 модель для 3D печати STL"),
        ("cm0 board", "Raspberry Pi CM0 схема распиновки и питание 5V"),
        ("soldering", "Пайка латунных резьбовых вставок M3 в пластик PLA"),
        ("cad guide", "Моделирование шестеренок и допуски под FDM печать"),
        ("subghz", "CC1101 антенна 433 МГц настройка КСВ и дальности"),
    ],
    "news_reading": [
        ("item id", "Show HN: Open source browser extension architecture"),
        ("post 91234", "Как устроен современный интернет: длинный разбор на Хабре"),
        ("world europe", "European Tech Regulation Update - Breaking News"),
        ("wiki", "History of Unix Operating Systems - Wikipedia"),
        ("article", "Аналитический обзор экономики и технологических трендов"),
        ("digest", "Утренний дайджест главных мировых новостей сегодня"),
        ("essay", "Почему простые архитектуры выигрывают на длинной дистанции"),
        ("science", "Новые открытия астрономов и миссия к спутникам Юпитера"),
        ("review", "Большой обзор изменений в городской инфраструктуре"),
        ("journal", "История создания первых персональных компьютеров статья"),
        ("newsletter", "Еженедельная рассылка: интересные лонгриды выходного дня"),
        ("report", "Главные события недели в мире науки и культуры"),
    ],
}

AMBIGUOUS_SAMPLES = [
    ("dev_code", "youtube.com", "watch", "Go Concurrency Patterns & Mutexes Full Tutorial"),
    ("ai_research", "youtube.com", "watch", "Fine-tuning FunctionGemma 270M with LoRA and Unsloth"),
    ("hardware_3d", "youtube.com", "watch", "Creality K1C Klipper Input Shaper & Bed Leveling Mod"),
    ("finance", "youtube.com", "watch", "Разбор инвестиций в облигации и ETF на 2026 год"),
    ("dev_code", "reddit.com", "r golang", "Best practices for structured logging with slog in Go"),
    ("hardware_3d", "reddit.com", "r 3dprinting", "Fixing Z-banding on CoreXY printer with PETG"),
    ("finance", "reddit.com", "r personalfinance", "Index funds vs high yield savings account"),
    ("ai_research", "reddit.com", "r LocalLLaMA", "Running 270M quantized ONNX models in Chrome WebGPU"),
    ("finance", "google.com", "search", "Различия кредитных продуктов: анализ - Google"),
    ("dev_code", "google.com", "search", "chrome.tabs.group multiple windows error fix"),
    ("shopping", "google.com", "search", "Купить термопасту Arctic MX-6 цена Вильнюс"),
    ("hardware_3d", "google.com", "search", "M3 heat set insert hole diameter FDM tolerance"),
    ("finance", "docs.google.com", "spreadsheets", "Personal Monthly Budget & Expenses 2026"),
    ("dev_code", "docs.google.com", "document", "Backend Microservices Architecture & API RFC"),
    ("ai_research", "medium.com", "ai", "Distilling Small Language Models for Browser Edge AI"),
    ("dev_code", "habr.com", "ru articles", "Оптимизация WebAssembly и GC в Go 1.24"),
    ("hardware_3d", "aliexpress.com", "item", "Ceramic Heater Hotend Nozzle Kit for Creality K1C"),
    ("shopping", "aliexpress.com", "item", "Ergonomic Desk Mat & Wireless Mouse Bundle"),
]

TOOL_EXAMPLES = [
    # group_tabs (semantic vs domain)
    ("group_tabs", {"strategy": "semantic"}, [
        "smart group my tabs", "group tabs by topic", "group tabs semantically",
        "organize tabs into smart categories", "auto group tabs by subject",
        "сгруппируй вкладки по смыслу", "разложи табки по темам",
        "умная группировка вкладок", "сгруппируй табки по категориям",
        "рассортируй открытые вкладки по темам",
    ]),
    ("group_tabs", {"strategy": "domain"}, [
        "group tabs by domain", "group tabs by website", "cluster tabs by hostname",
        "сгруппируй вкладки по доменам", "сгруппируй табки по сайтам",
        "разбей вкладки по доменам",
    ]),
    # close_tabs (duplicates, stale, keyword)
    ("close_tabs", {"mode": "duplicates"}, [
        "close duplicate tabs", "remove duplicates", "dedupe open tabs",
        "удали дубликаты вкладок", "закрой дубли табок", "убери одинаковые вкладки",
        "почисти дубли", "закрыть повторяющиеся вкладки",
    ]),
    ("close_tabs", {"mode": "stale"}, [
        "close stale tabs", "close old inactive tabs", "remove forgotten tabs",
        "закрой старые неактивные вкладки", "удали забытые табки",
        "закрой все висящие мертвым грузом вкладки",
    ]),
    # filter_tabs (all, stale, heavy, keyword)
    ("filter_tabs", {"category": "stale"}, [
        "show stale inactive tabs", "filter stale tabs", "find forgotten tabs",
        "покажи старые неактивные вкладки", "найди забытые табки",
        "какие вкладки давно не открывались",
    ]),
    ("filter_tabs", {"category": "heavy"}, [
        "show heavy memory tabs", "filter heavy ram tabs", "which tabs use most memory",
        "покажи тяжелые вкладки", "какие табки жрут больше всего памяти",
        "найди ресурсоемкие вкладки",
    ]),
    # discard_tabs
    ("discard_tabs", {"heavy_only": True}, [
        "unload heavy ram tabs", "discard heavy memory tabs", "freeze heavy tabs",
        "выгрузи тяжелые вкладки из памяти", "усыпи прожорливые табки",
        "освободи память от тяжелых вкладок",
    ]),
    ("discard_tabs", {"heavy_only": False}, [
        "discard inactive tabs", "unload background tabs from ram", "sleep unused tabs",
        "усыпи неактивные вкладки", "выгрузи фоновые табки",
    ]),
    # analyze_tabs (oldest, top_domains, summary)
    ("analyze_tabs", {"metric": "oldest"}, [
        "what tabs are open longest", "which tabs are the oldest", "top oldest tabs",
        "какие вкладки висят дольше всего", "какие табки открыты дольше всего",
        "покажи самые старые вкладки по времени",
    ]),
    ("analyze_tabs", {"metric": "top_domains"}, [
        "what is the most used domain", "top domains open", "most popular domain",
        "какой самый популярный домен", "на каком сайте больше всего вкладок",
    ]),
    ("analyze_tabs", {"metric": "summary"}, [
        "status summary", "summarize my open tabs", "how many tabs are open in total",
        "общая сводка по вкладкам", "сколько всего вкладок открыто",
    ]),
    # search_vault (pinned / general)
    ("search_vault", {"action": "filter", "pinned_only": True}, [
        "show pinned tabs in vault", "find saved pinned tabs",
        "покажи закрепленные вкладки в хранилище", "найди сохраненные закрепленные табки",
    ]),
]

KEYWORDS = [
    ("gmail", ["gmail", "почтой", "почту", "gmail.com"]),
    ("youtube", ["youtube", "ютуб", "ютубом"]),
    ("github", ["github", "гитхаб", "гит"]),
    ("google", ["google", "гугл", "гуглом"]),
    ("reddit", ["reddit", "реддит"]),
    ("notion", ["notion", "ноушн"]),
    ("telegram", ["telegram", "телеграм", "телега"]),
    ("aliexpress", ["aliexpress", "алиэкспресс"]),
    ("figma", ["figma", "фигма"]),
    ("jira", ["jira", "джира"]),
    ("slack", ["slack", "слэк"]),
    ("printables", ["printables"]),
    ("arxiv", ["arxiv"]),
    ("amazon", ["amazon", "амазон"]),
    ("docs", ["docs", "доки"]),
    ("wikipedia", ["wikipedia", "википедия"]),
]

VAULT_TOPICS = [
    ("code", ["код и разработку", "code and programming", "github repos"]),
    ("docs", ["статьи и документацию", "articles and docs", "notes and wiki"]),
    ("today", ["за сегодня", "saved today"]),
    ("yesterday", ["за вчера", "from yesterday"]),
    ("3d printing", ["про 3D печать", "about 3d printing"]),
    ("finance", ["про финансы", "finance and banking"]),
    ("shopping", ["про покупки", "shopping carts"]),
    ("ai", ["про нейросети", "about AI and models"]),
]


def build_tab_topic_rows():
    rows = []
    rng = random.Random(SEED)
    suffixes = ["", " - Chrome", " | Overview", " (2026)"]
    for cat in CATEGORIES:
        domains = TOPIC_DOMAINS[cat]
        snippets = TOPIC_SNIPPETS[cat]
        for dom in domains:
            for path, title in snippets:
                clean_dom = dom.replace("www.", "").lower()
                for sfx in suffixes[:2]:
                    text = f"{clean_dom} | {path} | {title}{sfx}"[:180]
                    rows.append({"text": text, "label": CATEGORIES.index(cat), "category": cat})
                # Augmented truncated / noisy variant
                short_title = " ".join(title.split()[:4])
                rows.append({
                    "text": f"{clean_dom} |  | {short_title}"[:180],
                    "label": CATEGORIES.index(cat),
                    "category": cat,
                })
                # Pathless full-title variant
                rows.append({
                    "text": f"{clean_dom} |  | {title}"[:180],
                    "label": CATEGORIES.index(cat),
                    "category": cat,
                })
    for cat, dom, path, title in AMBIGUOUS_SAMPLES:
        for sfx in suffixes:
            for _ in range(8):
                rows.append({
                    "text": f"{dom} | {path} | {title}{sfx}"[:180],
                    "label": CATEGORIES.index(cat),
                    "category": cat,
                })

    # Deduplicate before splitting so train and val do not leak exact duplicates
    seen = set()
    unique_rows = []
    for r in rows:
        if r["text"] not in seen:
            seen.add(r["text"])
            unique_rows.append(r)

    rng.shuffle(unique_rows)
    split = int(len(unique_rows) * 0.875)
    return unique_rows[:split], unique_rows[split:]


def build_functiongemma_rows():
    rows = []
    rng = random.Random(SEED + 1)
    for tool_name, args, prompts in TOOL_EXAMPLES:
        for p in prompts:
            rows.append({"user": p, "tool_name": tool_name, "tool_args": args})
            rows.append({"user": f"{p} please", "tool_name": tool_name, "tool_args": args})
            rows.append({"user": f"пожалуйста, {p}", "tool_name": tool_name, "tool_args": args})

    for canonical, variants in KEYWORDS:
        for kw in variants:
            # analyze_tabs count
            for tmpl in [
                f"how many tabs with {kw}",
                f"how many tabs I have with {kw}?",
                f"how many tabs with {kw} there?",
                f"count {kw} tabs",
                f"сколько вкладок с {kw}?",
                f"сколько открыто вкладок {kw}",
                f"сколько табок про {kw}",
            ]:
                rows.append({
                    "user": tmpl,
                    "tool_name": "analyze_tabs",
                    "tool_args": {"metric": "count", "query": canonical},
                })
            # close_tabs keyword
            for tmpl in [
                f"close all {kw} tabs",
                f"close tabs matching {kw}",
                f"remove all {kw} tabs",
                f"закрой все вкладки с {kw}",
                f"закрой табки с {kw}",
                f"удали табки {kw}",
            ]:
                rows.append({
                    "user": tmpl,
                    "tool_name": "close_tabs",
                    "tool_args": {"mode": "keyword", "query": canonical},
                })
            # filter_tabs keyword
            for tmpl in [
                f"show {kw} tabs",
                f"filter tabs by {kw}",
                f"find open {kw} tabs",
                f"покажи вкладки {kw}",
                f"отфильтруй табки по {kw}",
            ]:
                rows.append({
                    "user": tmpl,
                    "tool_name": "filter_tabs",
                    "tool_args": {"category": "all", "query": canonical},
                })
            # discard_tabs keyword
            for tmpl in [
                f"discard {kw} tabs",
                f"unload {kw} tabs from memory",
                f"усыпи вкладки {kw}",
            ]:
                rows.append({
                    "user": tmpl,
                    "tool_name": "discard_tabs",
                    "tool_args": {"heavy_only": False, "query": canonical},
                })

    for canonical, variants in VAULT_TOPICS:
        for phrase in variants:
            for tmpl in [
                f"find saved tabs {phrase}",
                f"search vault {phrase}",
                f"найди в хранилище вкладки {phrase}",
            ]:
                rows.append({
                    "user": tmpl,
                    "tool_name": "search_vault",
                    "tool_args": {"action": "filter", "query": canonical},
                })
            for tmpl in [
                f"restore saved tabs {phrase}",
                f"восстанови вкладки {phrase}",
            ]:
                rows.append({
                    "user": tmpl,
                    "tool_name": "search_vault",
                    "tool_args": {"action": "restore", "query": canonical},
                })

    # Deduplicate by user prompt so val set is strictly unseen during training
    seen = set()
    unique_rows = []
    for r in rows:
        key = r["user"].lower()
        if key not in seen:
            seen.add(key)
            unique_rows.append(r)

    rng.shuffle(unique_rows)
    split = int(len(unique_rows) * 0.85)
    train_rows = unique_rows[:split]
    val_rows = unique_rows[split:]
    # Upsample core single-intent rows inside train only for balanced epochs
    core_prompts = {p.lower() for _, _, ps in TOOL_EXAMPLES for p in ps}
    extra_core = [r for r in train_rows if r["user"].lower() in core_prompts]
    train_rows = train_rows + extra_core * 3
    rng.shuffle(train_rows)
    return train_rows, val_rows


def write_jsonl(path, items):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        for item in items:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")


def main():
    out_dir = os.path.join(os.path.dirname(__file__), "work")
    tab_train, tab_val = build_tab_topic_rows()
    fg_train, fg_val = build_functiongemma_rows()

    write_jsonl(os.path.join(out_dir, "tab_topics_train.jsonl"), tab_train)
    write_jsonl(os.path.join(out_dir, "tab_topics_val.jsonl"), tab_val)
    write_jsonl(os.path.join(out_dir, "functiongemma_train.jsonl"), fg_train)
    write_jsonl(os.path.join(out_dir, "functiongemma_val.jsonl"), fg_val)

    print(f"tab_topics: train={len(tab_train)}, val={len(tab_val)}")
    print(f"functiongemma: train={len(fg_train)}, val={len(fg_val)}")


if __name__ == "__main__":
    main()
