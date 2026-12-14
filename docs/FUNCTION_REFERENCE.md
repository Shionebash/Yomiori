# Referencia de Funciones — Yomiori (*Shiori Yomu*)

Este documento describe las responsabilidades de los módulos de Rust y JavaScript. La [referencia de Modo Cine](MODO_CINE.md) detalla también las funciones de los analizadores de Python.

---

## 1. Modelos de datos (`src/models.rs`)

| Elemento | Responsabilidad |
| :--- | :--- |
| `ContentKind` | Enumeración (`Manga`, `Manhwa`, `Novel`, `Mixed`) que identifica el formato de lectura de una serie o fuente. |
| `ContentRating` | Enumeración (`Safe`, `Suggestive`, `Erotica`, `Pornographic`, `Unknown`) para la clasificación por edad. |
| `ContentRating::is_adult()` | Devuelve `true` para `Erotica` y `Pornographic`, determinando el marcado `+18`. |
| `ContentRating::from_str_loose(raw)` | Normaliza cadenas externas (`safe`, `suggestive`, `erotica`, `18+`, `+18`, `nsfw`, `hentai`, etc.) a `ContentRating`. |
| `SeriesSummary` | Ficha resumida de una serie en el catálogo, biblioteca o historial; incluye `kind`, `content_rating`, `is_adult` y `sources` vinculados. |
| `ChapterSummary` | Metadatos de un capítulo; incluye `external_url` opcional para capítulos externos (p. ej. Webtoon/MangaPlus en MangaDex). |
| `SearchResponse` | Respuesta de `search_catalog` con `items: Vec<SeriesSummary>` y `warnings: Vec<String>` para avisos no fatales de fuentes. |
| `AppSettings` | Preferencias persistidas del usuario (`languages`, `theme`, `default_manga_mode`, `novel_font_size`, `novel_theme`, `local_folders`, `disabled_builtins`, `show_nsfw`, `blur_nsfw_covers`, `show_external_chapters`). Todos los campos usan `#[serde(default)]` para retrocompatibilidad. |
| `CustomSourceScript` / `JsonApiConfig` / `SearchRule` / `SeriesRule` / `ChapterRule` | Definición declarativa y segura (sin código ejecutable) de una fuente personalizada, incluyendo `default_adult`, `item_kind_path`, `item_adult_path`, `series_kind_path`, `series_adult_path` y `remove_selectors`. |

---

## 2. Almacenamiento atómico (`src/storage.rs`)

| Función | Responsabilidad |
| :--- | :--- |
| `series_matches(a, b)` | Comprueba si dos `SeriesSummary` representan la misma obra comparando `(source_id, id)` y sus referencias cruzadas en `sources`. |
| `AppStore::load_default()` | Carga `yomiori_state.json` desde `data_local_dir()/Yomiori/`. Si no existe, migra automáticamente desde el archivo heredado `TomoReader/tomo_state.json` si está presente. |
| `AppStore::load_from_path(path)` | Lee y deserializa el estado desde `path`. Si el JSON está corrupto, invoca `backup_corrupt_file` antes de volver a valores por defecto. |
| `AppStore::backup_corrupt_file(path)` | Copia un archivo de estado inválido a `<nombre>.corrupt.<timestamp>.bak` para evitar pérdida silenciosa de datos. |
| `AppStore::persist_locked(data)` | Guarda el estado de forma **atómica**: escribe a `.json.tmp`, ejecuta `sync_all()` y reemplaza el archivo destino con `fs::rename`. |
| `AppStore::get_state()` | Devuelve una copia del estado actual (`AppStateData`). |
| `AppStore::update_settings(settings)` | Reemplaza y persiste `AppSettings`. |
| `AppStore::toggle_library(series)` | Agrega o elimina una serie de la biblioteca usando `series_matches` para evitar duplicados multi-fuente. |
| `AppStore::record_history(...)` | Registra la lectura en el historial (máximo 80 entradas deduplicadas) y sincroniza `last_chapter_id` y `read_chapters` en la biblioteca si la serie está guardada. |
| `AppStore::save_custom_source(script)` | Valida `id`/`name` no vacíos, inserta o actualiza el script personalizado y persiste el estado. |
| `AppStore::delete_custom_source(id)` | Elimina un script personalizado por `id` y persiste el estado. |
| `AppStore::get_custom_source(id)` | Recupera un `CustomSourceScript` por `id`. |

---

## 3. Comandos IPC y proxy seguro (`src/main.rs`)

| Función / Comando | Responsabilidad |
| :--- | :--- |
| `build_http_client()` | Construye el cliente `reqwest` compartido con `User-Agent` dinámico (`Yomiori/<versión>`) y timeout de 20 s. |
| `is_disallowed_ip(ip)` | Determina si una IPv4 o IPv6 pertenece a rangos locales, privados, loopback, link-local, CGNAT, multicast o mapeados a IPv4 privada. |
| `is_safe_proxy_url(raw)` | Valida que una URL sea `http`/`https` pública (anti-SSRF), bloqueando `localhost`, dominios locales e IPs restringidas. |
| `has_image_magic(bytes)` | Verifica firmas binarias de imagen (`JPEG`, `PNG`, `GIF`, `WEBP`, `AVIF`) como respaldo cuando un CDN omite `Content-Type: image/*`. |
| `get_app_state` *(IPC)* | Devuelve el estado completo (`AppStateData`) al frontend. |
| `list_sources` *(IPC)* | Lista fuentes integradas (`mangadex`, `gutendex`, `local`) y personalizadas con su estado habilitado/deshabilitado. |
| `search_catalog` *(IPC)* | Consulta fuentes activas en paralelo, aplica filtros de tipo y `+18`, recopila errores en `warnings` y fusiona series duplicadas. |
| `fetch_single_source_detail(...)` | Carga el detalle de una serie desde una fuente concreta, completa `sources`/`source_name` y ordena capítulos con `merge::sort_chapters`. |
| `get_series_detail` *(IPC)* | Obtiene capítulos de una o varias fuentes vinculadas en paralelo, ordena/fusiona resultados y preserva avisos de fuentes que fallaron. |
| `find_matching_sources` *(IPC)* | Busca coincidencias de una serie en el resto de fuentes activas para enlazarla y unificar sus capítulos. |
| `get_chapter_content` *(IPC)* | Delega la extracción de páginas de imagen o párrafos de texto a la fuente correspondiente. |
| `detect_source_url` *(IPC)* | Ejecuta `detector::detect_url` sobre una URL proporcionada por el usuario. |
| `test_source_script` *(IPC)* | Ejecuta `connector::test_script` en modo `search`, `series` o `chapter`. |
| `open_direct_url` *(IPC)* | Abre una URL directamente en el lector usando un `CustomSourceScript` temporal. |
| `open_external_url` *(IPC)* | Valida una URL pública con `is_safe_proxy_url` y la abre de forma segura en el navegador del sistema sin invocación de shell. |
| `save_custom_source` / `delete_custom_source` / `update_settings` / `toggle_library` / `record_history` *(IPC)* | Wrappers IPC sobre los métodos correspondientes de `AppStore`. |
| Protocolo `tomo-img` | Intercepta peticiones de imagen del WebView, aplica `is_safe_proxy_url`, inyecta `Referer` seguro, valida tamaño (`<= 25 MB`) y tipo de imagen, y responde con caché HTTP de 24 h. |

---

## 4. Motor de fusión y ordenación (`src/merge.rs`)

| Función | Responsabilidad |
| :--- | :--- |
| `fold_diacritic(ch)` | Elimina tildes y diacríticos comunes para comparación insensible a acentos. |
| `strip_bracketed_noise(input)` | Retira etiquetas entre corchetes o paréntesis como `[ES]`, `(Manhwa)`, `[Official]`. |
| `normalize_title(raw)` | Convierte un título a una clave alfanumérica normalizada en minúsculas. |
| `title_keys(series)` | Genera las claves normalizadas del título principal y `alt_title`. |
| `kind_bucket(kind)` | Separa novelas (`1`) de formatos gráficos (`0`) para no mezclar novelas con mangas del mismo nombre. |
| `rating_severity(rating)` | Asigna prioridad numérica a `ContentRating` para conservar la clasificación más restrictiva al fusionar. |
| `series_source_ref(series)` / `ensure_sources_populated(series)` | Construye y garantiza que `series.sources` contenga al menos la referencia de su fuente primaria. |
| `merge_summary_into(base, incoming)` | Combina portadas, sinopsis más larga, autor, estado, idiomas, etiquetas, `kind` específico y banderas `is_adult`/`content_rating`. |
| `merge_series_results(items)` | Agrupa y fusiona resultados equivalentes provenientes de distintas fuentes. |
| `matches_series(target, candidate)` | Evalúa si dos series de fuentes distintas corresponden a la misma obra. |
| `parse_chapter_number(ch)` | Extrae el número decimal de capítulo desde `chapter_number` o patrones del título (`Cap. 12.5`, `Chapter 3`, etc.). |
| `sort_chapters(chapters)` | Ordena capítulos por número descendente, luego por prioridad de idioma (`es-la` → `es` → `en` → `local`) y nombre de fuente. |
| `merge_series_details(details, source_errors)` | Unifica capítulos de múltiples fuentes sin duplicados `(source_id, id)` y aplica `sort_chapters`. |

---

## 5. Fuentes integradas (`src/sources/`)

### MangaDex (`src/sources/mangadex.rs`)
| Función | Responsabilidad |
| :--- | :--- |
| `pick_localized` / `pick_exact_lang` / `pick_best_title` | Selecciona el mejor título priorizando `es-la` → `es` → `en` y preserva el original en `alt_title`. |
| `parse_series(item)` | Convierte un objeto JSON de MangaDex en `SeriesSummary`, clasificando `Manhwa` (`ko`, `zh`, `zh-hk`, `Long Strip`, `Web Comic`) vs `Manga`, y extrayendo `contentRating` e `is_adult`. |
| `fetch_external_only_chapter_ids(client, chapter_ids)` | Realiza una sola petición batch `/chapter?ids[]=...` para identificar qué `latestUploadedChapter` tienen `pages == 0` y solo enlace externo. |
| `search(client, query, languages, kind_filter, include_nsfw, include_external)` | Busca en `/manga` con filtros de idioma, origen (`ko`/`zh`/`zh-hk` o `ja`), `contentRating[]` según `include_nsfw`, y filtra series externas cuando `include_external == false`. |
| `get_series_detail(client, manga_id, languages, include_nsfw, include_external)` | Obtiene ficha y pagina completamente `/manga/{id}/feed` (`limit=250`, hasta 2000 capítulos), omitiendo o marcando `external_url` según `include_external`. |
| `get_chapter_content(client, chapter_id, chapter_title, is_manhwa)` | Consulta `/at-home/server/{id}`, arma las URLs de páginas (`data` o `data-saver`) y define `default_mode` (`webtoon` o `paged`). |

### Project Gutenberg (`src/sources/gutendex.rs`)
| Función | Responsabilidad |
| :--- | :--- |
| `pick_text_url(formats)` | Selecciona el mejor formato legible directo (`text/plain` UTF-8 o `text/html`) excluyendo `.zip`. |
| `parse_book(item)` | Convierte un libro de Gutendex en `SeriesSummary` (`ContentKind::Novel`, `ContentRating::Safe`). |
| `search` / `get_series_detail` / `get_chapter_content` | Consultan Gutendex validando estado HTTP, descargan el texto completo y extraen párrafos limpios. |
| `clean_gutenberg_text(raw)` / `extract_html_paragraphs(html)` | Eliminan licencias `*** START OF` / `*** END OF` o etiquetas HTML para producir párrafos legibles. |

### Biblioteca Local (`src/sources/local.rs`)
| Función | Responsabilidad |
| :--- | :--- |
| `natural_cmp(a, b)` | Ordenación alfanumérica natural para que `2.jpg` aparezca antes que `10.jpg`. |
| `infer_local_meta(name, default_kind)` | Detecta pistas en nombres de carpeta/archivo (`[+18]`, `[NSFW]`, `[Manhwa]`, `[Novela]`) para clasificar tipo y `+18`. |
| `extract_local_html_paragraphs(raw)` | Extrae texto limpio desde novelas `.html`/`.htm` usando `scraper`, ignorando etiquetas de formato/scripts. |
| `scan_local_folders(folders, query)` | Recorre las carpetas configuradas y construye `SeriesSummary` para carpetas de imágenes, `.cbz`/`.zip` y textos `.txt`/`.md`/`.html`/`.htm`. |
| `get_local_detail(path_str)` | Devuelve `SeriesDetail` con un capítulo único apuntando al archivo o carpeta local. |
| `read_local_chapter(path_str, title)` | Lee imágenes ordenadas con `natural_cmp` (codificadas en `data:` base64) o párrafos de texto/HTML limpio. |

---

## 6. Conectores personalizados y detector (`src/connector.rs`, `src/detector.rs`)

### Conector (`src/connector.rs`)
| Función | Responsabilidad |
| :--- | :--- |
| `extract_slug` / `json_at_path` / `json_str` / `resolve` | Utilidades de navegación de rutas JSON con puntos, extracción de slugs y resolución de URLs relativas. |
| `detect_adult_from_text` / `json_is_adult` | Detectan indicadores `+18`/NSFW en cadenas o campos booleanos/numéricos JSON. |
| `parse_content_kind(raw, fallback)` | Clasifica texto libre (`"Manga +18"`, `"Web Manhwa"`, `"Novela ligera"`) en `ContentKind`. |
| `parse_search_json` / `parse_series_json` / `parse_chapter_json` | Mapean respuestas JSON API a `SeriesSummary`, `SeriesDetail` (conservando `kind` e `is_adult` por ítem) y `ChapterContent`. |
| `search_custom` / `parse_search_html` | Ejecutan búsqueda vía JSON API, RSS/Atom/OPDS o scraping HTML con respaldo de atributos no vacíos. |
| `get_series_detail_custom` / `get_chapter_content_custom` | Obtienen detalle de serie y contenido de capítulo desde JSON API o HTML. |
| `parse_chapter_html` | Aplica `remove_selectors` (excluyendo anuncios/nodos no deseados y sus descendientes), selecciona atributos de imagen no vacíos (`data-src`, `src`) o párrafos de novela. |
| `test_script` | Prueba en vivo un `CustomSourceScript` en modo `search`, `series` o `chapter` devolviendo resumen y muestras. |

### Detector (`src/detector.rs`)
| Función | Responsabilidad |
| :--- | :--- |
| `detect_antibot(status, body)` | Identifica protecciones Cloudflare, DDoS-Guard o CAPTCHA (Yomiori informa el bloqueo y nunca los evade). |
| `analyze_document(...)` | Analiza JSON APIs directas, feeds XML/RSS/Atom/OPDS o documentos HTML heurísticamente para sugerir selectores y generar un `CustomSourceScript`. |
| `find_image_array_path(val, prefix, depth)` | Busca arreglos de imágenes en JSON tanto de cadenas (`["https://..."]`) como de objetos (`[{"url": "https://..."}]`). |
| `try_auto_discover_spa_api(...)` | Inspecciona hasta los primeros 5 bundles JS de una SPA para descubrir su API base, probar búsqueda, detalle y páginas de capítulo automáticamente. |
| `detect_url(client, raw_url)` | Descarga la URL objetivo y orquesta el análisis HTML/Feed/JSON/SPA devolviendo un `DetectionReport`. |

---

## 7. Frontend (`ui/app.js`)

| Función | Responsabilidad |
| :--- | :--- |
| `safeOrigin(url)` | Extrae `origin + "/"` seguro para enviarlo como `Referer` de portadas en lugar de rutas de API. |
| `proxyImg(url, referer)` | Construye la URL del proxy `tomo-img` compatible multiplataforma (Windows `http://tomo-img.localhost` y macOS/Linux `tomo-img://localhost`). |
| `kindMeta(kind)` | Traduce `ContentKind` a etiqueta legible y clase CSS diferenciada (`Manga`, `Manhwa`, `Novela`, `Mixto`). |
| `persistSettingsPatch(patch)` | Aplica un cambio parcial a `AppSettings` y lo persiste inmediatamente vía `update_settings`. |
| `refreshState()` | Sincroniza estado backend, fuentes, idiomas activos, toggles `+18`/capítulos externos y tema visual. |
| `runSearch()` | Ejecuta `search_catalog` con control de secuencia (`appState.seq.search`) para descartar respuestas obsoletas y muestra `warnings` de fuentes si existen. |
| `renderCardsGrid(container, items, emptyText)` | Renderiza tarjetas con badges de tipo, badge `+18`, contador de fuentes y difuminado opcional `.nsfw-blur`. |
| `renderLibrary()` / `renderHistory()` | Renderizan la biblioteca guardada y el historial de lectura con botón de continuación. |
| `openSeriesDetail(series)` / `renderSeriesDetail(detail)` | Cargan y muestran detalle de serie con control de secuencia, filtros por fuente/idioma, ordenación y etiqueta **Externo ↗** para capítulos externos. |
| `openChapter(ch)` / `openChapterAt(index)` | Abre capítulos externos en el navegador mediante `open_external_url`, o carga capítulos legibles en el lector respetando `content.default_mode` y registrando el historial. |
| `renderReaderContent()` / `stepPage(delta)` | Renderiza el lector en modo Webtoon, Paginado, Novela o Cine. En Cine, el reproductor gestiona el avance de páginas y los puntos de lectura. |
| `runDetector()` / `runScriptTest()` / `renderSettingsLists()` | Gestionan el detector de páginas (con resolución de ID canónico al abrir serie), probador de scripts y listas de fuentes/carpetas locales. |
| `bindEvents()` / `init()` | Enlazan todos los eventos de interfaz, atajos de teclado (`Escape`, flechas) e inicializan la aplicación. |
| `checkForUpdates()` / `formatUpdateDate()` / `showUpdateCard()` / `hideUpdateCard()` | Consultan las actualizaciones y presentan la versión disponible, su fecha y las notas de publicación. |
| `installUpdate()` / `bindUpdateProgress()` / `setUpdateCardProgress()` | Inician la instalación, reciben `update-progress` y reflejan el avance o los errores en la tarjeta. |

## 8. Modo Cine

La [referencia técnica de Modo Cine](MODO_CINE.md) agrupa las funciones por etapa para facilitar el mantenimiento.

- [Comandos de Tauri y resolución de archivos offline](MODO_CINE.md#recorrido-de-un-capítulo)
- [Scripts del analizador, detección de viñetas y exportación](MODO_CINE.md#scripts-de-python)
- [Cámara, transiciones y reproductor](MODO_CINE.md#cámara-transiciones-y-controles)
- [Pruebas y entrega de Windows](MODO_CINE.md#pruebas-de-regresión-y-entrega)
