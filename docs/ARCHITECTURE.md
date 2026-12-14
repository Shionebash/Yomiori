# Arquitectura de Yomiori (*Shiori Yomu*)

Este documento describe cómo está organizado **Yomiori**, el flujo de datos entre la interfaz y el backend en Rust, y las garantías de seguridad y persistencia del sistema.

---

## Visión general

Yomiori usa **Tauri v2** con un frontend estático ligero (`ui/`) sin frameworks pesados ni bundlers, comunicándose con un backend en **Rust** (`src/`) mediante comandos IPC (`invoke`) y un protocolo personalizado de imágenes (`tomo-img`).

```mermaid
flowchart LR
    UI["Frontend (ui/index.html, app.js, styles.css)"]
    IPC["Comandos Tauri IPC (src/main.rs)"]
    PROXY["Protocolo tomo-img (Anti-SSRF + Validación)"]
    STORE["AppStore Atómico (src/storage.rs)"]
    MERGE["Motor de Fusión (src/merge.rs)"]
    MD["MangaDex (src/sources/mangadex.rs)"]
    GT["Gutendex (src/sources/gutendex.rs)"]
    LOC["Local (src/sources/local.rs)"]
    CONN["Conector Custom (src/connector.rs)"]
    DET["Auto-Detector (src/detector.rs)"]

    UI <-->|invoke| IPC
    UI -->|img src| PROXY
    IPC --> STORE
    IPC --> MERGE
    IPC --> MD
    IPC --> GT
    IPC --> LOC
    IPC --> CONN
    IPC --> DET
```

---

## Mapa de módulos

| Archivo | Responsabilidad principal |
| :--- | :--- |
| `src/main.rs` | Punto de entrada Tauri, cliente HTTP, comandos IPC, agregación de búsqueda, ordenación de capítulos y protocolo seguro `tomo-img`. |
| `src/models.rs` | Estructuras de datos compartidas (`SeriesSummary`, `ChapterSummary`, `ContentKind`, `ContentRating`, `CustomSourceScript`, `AppSettings`, `SearchResponse`). |
| `src/storage.rs` | Persistencia en disco (`yomiori_state.json`) con escritura atómica (`.json.tmp` + `rename`), respaldo de corrupción y migración desde `tomo_state.json`. |
| `src/merge.rs` | Normalización de títulos, deduplicación multi-fuente, propagación de `is_adult`/`content_rating` y ordenación unificada de capítulos. |
| `src/sources/mangadex.rs` | Cliente de la API oficial de MangaDex: búsqueda con filtro `+18` y verificación batch de capítulos externos, paginación completa del feed y servidor `at-home`. |
| `src/sources/gutendex.rs` | Cliente de Project Gutenberg (Gutendex): búsqueda de novelas de dominio público y extracción limpia de texto/HTML. |
| `src/sources/local.rs` | Escáner de carpetas locales, lectura de `.cbz`/`.zip` con orden numérico natural, parser HTML para novelas e inferencia de etiquetas (`[+18]`, `[Manhwa]`). |
| `src/connector.rs` | Motor de fuentes personalizadas: soporta JSON API, RSS/Atom/OPDS y scraping HTML con `remove_selectors`, atributos lazy-load y clasificación por ítem. |
| `src/detector.rs` | Analizador de URLs de solo lectura: detecta anti-bot, JSON APIs, feeds, páginas HTML y descubre endpoints ocultos en bundles JS de SPAs. |
| `ui/index.html` | Maquetación de vistas (`Explorar`, `Biblioteca`, `Historial`, `Detector y Fuentes`, `Detalle` y `Lector`). |
| `ui/app.js` | Estado del cliente, control de concurrencia (secuencias), renderizado de tarjetas/badges, lector y sincronización de ajustes. |
| `ui/styles.css` | Sistema visual (*Nocturne* y *Washi Paper*), badges diferenciados por tipo/`+18`, difuminado NSFW y diseño accesible. |

---

## Flujos críticos

### 1. Búsqueda y clasificación de catálogo (`search_catalog`)
1. Lee la configuración actual (`languages`, `show_nsfw`, `show_external_chapters`, `disabled_builtins`, `custom_sources`).
2. Consulta en paralelo **MangaDex**, **Gutendex**, **Biblioteca Local** y todos los **conectores personalizados** habilitados.
3. Si alguna fuente falla, captura el error en `SearchResponse.warnings` en lugar de ocultarlo o abortar el resto.
4. En MangaDex, cuando `show_external_chapters` es `false`, realiza una única consulta batch (`/chapter?ids[]=...`) sobre `latestUploadedChapter` para excluir series que solo contienen capítulos externos sin páginas internas.
5. Aplica los filtros finales de tipo (`manga` / `manhwa` / `novel`) y clasificación `+18` (`all` / `safe` / `adult`).
6. Fusiona series equivalentes entre distintas fuentes mediante `merge::merge_series_results`.

### 2. Seguridad del proxy `tomo-img`
Para evitar popups, trackers y bloqueos de `Referer` sin exponer la red local:
- `is_safe_proxy_url` valida esquema (`http`/`https`) y bloquea `localhost`, dominios `.local`/`.internal`/`.lan`, IPs privadas RFC1918, loopback (`127.0.0.0/8`, `::1`), CGNAT (`100.64.0.0/10`) y link-local (`169.254.0.0/16`, `fe80::/10`).
- Verifica `Content-Type: image/*` o firma binaria válida (`JPEG`, `PNG`, `GIF`, `WEBP`, `AVIF`).
- Rechaza respuestas superiores a **25 MB** (`HTTP 413`).

### 3. Persistencia atómica (`AppStore`)
- Al iniciar (`load_default`), carga `yomiori_state.json` dentro de `data_local_dir()/Yomiori/`. Si aún no existe pero existe el archivo heredado `TomoReader/tomo_state.json`, migra automáticamente el estado en memoria.
- Cada escritura serializa a `yomiori_state.json.tmp`, hace `sync_all()` a disco y reemplaza atómicamente con `fs::rename`.
- Si un archivo existente está corrupto, crea una copia `.corrupt.<timestamp>.bak` antes de restaurar valores por defecto.

### 4. Preparación y reproducción de Modo Cine

El comando `analyze_chapter_motion` usa la descarga local y elige el analizador de manga o manhwa. El proceso auxiliar genera capas WebP y una secuencia en `motion/timeline.json`. Rust comunica el progreso mediante `motion-progress` y entrega la secuencia al lector con `get_motion_timeline`. La interfaz ajusta el encuadre al visor durante la reproducción.

Consulta el [recorrido de un capítulo](MODO_CINE.md#recorrido-de-un-capítulo) para localizar cada etapa y la [guía de diagnóstico](MANGA_CINE.md) para comprobar las máscaras.
