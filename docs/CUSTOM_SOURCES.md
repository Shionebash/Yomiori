# Guía de Fuentes Personalizadas (`CustomSourceScript`)

**Yomiori** permite agregar sitios externos mediante scripts declarativos en formato JSON. Los scripts **no ejecutan código arbitrario**: solo describen rutas JSON, feeds RSS/Atom/OPDS o selectores CSS que el motor en Rust evalúa de forma segura.

---

## Estructura general de `CustomSourceScript`

```json
{
  "id": "mi-fuente",
  "name": "Mi Fuente",
  "enabled": true,
  "base_url": "https://ejemplo.org",
  "content_kind": "manhwa",
  "default_adult": false,
  "languages": ["es"],
  "headers": {},
  "feed_url": null,
  "json_api": null,
  "search": null,
  "series": null,
  "chapter": {
    "mode": "images",
    "image_selector": ".reading-content img",
    "image_attr": "data-src,data-lazy-src,src",
    "text_selector": null,
    "remove_selectors": ["script", "style", "iframe", ".ads"],
    "next_link_selector": null,
    "prev_link_selector": null
  },
  "notes": "Descripción opcional."
}
```

### Campos clave de clasificación
- `content_kind`: `"manga"`, `"manhwa"`, `"novel"` o `"mixed"`.
- `default_adult`: `true` si todo el sitio es contenido `+18`; `false` por defecto (se puede sobreescribir por serie en JSON API mediante `item_adult_path` / `series_adult_path`).

---

## Modo 1: Sitio SPA con API JSON (`json_api`)

Ideal para sitios modernos (React/Vue/Vite) que sirven catálogo, capítulos e imágenes desde endpoints JSON. El **Detector de Páginas** genera esta configuración automáticamente en la mayoría de SPAs sin anti-bot.

```json
{
  "id": "ejemplo-api",
  "name": "Ejemplo API",
  "enabled": true,
  "base_url": "https://ejemplo.org",
  "content_kind": "mixed",
  "default_adult": false,
  "languages": ["es"],
  "headers": {},
  "feed_url": null,
  "json_api": {
    "search_url": "https://api.ejemplo.org/series?q={query}",
    "search_items_path": "data.items",
    "item_id_path": "slug",
    "item_title_path": "title",
    "item_cover_path": "cover_url",
    "item_desc_path": "synopsis",
    "item_kind_path": "type",
    "item_adult_path": "is_adult",
    "series_url_template": "https://api.ejemplo.org/series/{id}",
    "series_title_path": "data.title",
    "series_desc_path": "data.synopsis",
    "series_cover_path": "data.cover_url",
    "series_kind_path": "data.type",
    "series_adult_path": "data.is_adult",
    "chapters_path": "data.chapters",
    "chapter_id_path": "id",
    "chapter_title_path": "title",
    "chapter_number_path": "number",
    "reverse_chapters": false,
    "chapter_url_template": "https://api.ejemplo.org/chapter/{id}",
    "pages_path": "data.pages",
    "page_url_field": "url",
    "text_path": null
  },
  "search": null,
  "series": null,
  "chapter": {
    "mode": "images",
    "image_selector": null,
    "image_attr": null,
    "text_selector": null,
    "remove_selectors": [],
    "next_link_selector": null,
    "prev_link_selector": null
  },
  "notes": "Soporta sitios mixtos clasificando cada serie por 'type' y '+18' por 'is_adult'."
}
```

### Notas importantes sobre `json_api`
- Las rutas soportan notación con puntos e índices numéricos (por ejemplo `data.0.pages`).
- `page_url_field`: déjalo en `null` si `pages_path` devuelve `["https://..."]`, o pon el nombre del campo (ej. `"url"` o `"src"`) si devuelve objetos `[{"url": "https://..."}]`.
- `text_path`: si se configura (para novelas), el lector abrirá el capítulo en modo texto limpio.
- `item_adult_path` / `series_adult_path`: acepta booleanos (`true`/`false`), números (`1`/`0`) o texto (`"+18"`, `"nsfw"`, `"erotica"`, `"adult"`).

---

## Modo 2: Scraping HTML (`search`, `series`, `chapter`)

Para sitios HTML tradicionales sin protección anti-bot:
- `image_attr`: lista separada por comas en orden de prioridad (ej. `"data-src,data-lazy-src,src"`). Yomiori ignora atributos vacíos (`data-src=""`) y pasa al siguiente automáticamente.
- `remove_selectors`: lista de selectores CSS cuyos elementos y descendientes se excluyen antes de extraer imágenes o párrafos de novela (útil para banners, marcas de agua o anuncios incrustados).

---

## Modo 3: Feeds RSS / Atom / OPDS (`feed_url`)

Si el sitio ofrece un feed limpio (muy común en blogs de novelas), basta con indicar `feed_url` y configurar `chapter.mode = "novel"` junto con `chapter.text_selector`.

---

## Cómo probar tu script

1. Ve a **Detector y Fuentes** en la barra lateral.
2. Pega una URL en el **Detector de Páginas** para autogenerar el borrador o carga una plantilla en el editor.
3. Usa el **Probador de Scripts** eligiendo el modo (`search`, `series` o `chapter`) antes de pulsar **Guardar Fuente**.
