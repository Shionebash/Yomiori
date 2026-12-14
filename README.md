<p align="center">
  <img src="ui/assets/wordmark-banner.jpg" alt="Yomiori — Shiori Yomu" width="760" />
</p>

# Yomiori — *Shiori Yomu*

**Yomiori** (*Shiori Yomu*: **栞** marcapáginas + **読む** leer) es un lector de escritorio limpio, rápido y sin anuncios para **Manga**, **Manhwa**, **Manhua** y **Novelas**, construido con **Rust + Tauri v2** y una interfaz ligera en HTML/CSS/JS nativo.

---

## Características principales

- **Catálogo unificado multi-formato**:
  - **MangaDex (API oficial)**: búsqueda, clasificación automática entre *Manga* y *Manhwa* (`ko`, `zh`, `zh-hk` y etiqueta *Long Strip*), paginación completa de capítulos y soporte opcional para capítulos externos.
  - **Project Gutenberg (Gutendex)**: miles de novelas de dominio público en español e inglés con limpieza automática de cabeceras y HTML.
  - **Biblioteca Local**: soporte para carpetas de imágenes, archivos `.cbz`/`.zip` (con orden numérico natural `2.jpg` antes que `10.jpg`) y novelas `.txt`, `.md` y `.html`.
  - **Conectores Personalizados (HTML, RSS/Atom/OPDS y JSON API)** + **Auto-detector de páginas** que inspecciona sitios estáticos y SPAs sin ejecutar JavaScript de terceros.
- **Clasificación clara y control de contenido `+18`**:
  - Etiquetas diferenciadas para **Manga**, **Manhwa**, **Novela**, **Mixto** y **`+18`**.
  - El contenido `+18` (NSFW) viene **oculto por defecto** y puede habilitarse desde Ajustes junto con el difuminado opcional de portadas.
  - Los capítulos externos de MangaDex (p. ej. Webtoon/MangaPlus sin páginas internas) se ocultan por defecto para evitar fichas vacías, y pueden mostrarse opcionalmente desde Ajustes con la etiqueta **Externo ↗**.
- **Lector sin distracciones**:
  - Modo **Webtoon** (scroll continuo con ajuste de ancho) y **Paginado** (navegación con flechas del teclado y clic).
  - Modo **Novela** con tamaño de fuente y temas de lectura (*Tinta Oscura*, *Sepia*, *Papel Claro*) persistidos automáticamente.
- **Seguridad y persistencia robusta**:
  - Proxy de imágenes `tomo-img` en Rust con protección **anti-SSRF** (bloquea IPs privadas, `localhost` y rangos link-local), validación de `Content-Type`/firma binaria y límite de 25 MB.
  - Guardado atómico de estado (`yomiori_state.json`) con respaldo automático (`.corrupt.<timestamp>.bak`) ante corrupción y migración automática desde `tomo_state.json`.

---

## Requisitos y desarrollo local

### Prerrequisitos
- **Rust** (stable, `cargo` y `rustc`)
- **Tauri CLI v2** (`cargo install tauri-cli --version "^2"`)
- Dependencias de WebView del sistema (WebView2 en Windows, WebKitGTK en Linux, Xcode CLT en macOS).

### Comandos

```bash
# Ejecutar pruebas unitarias
cargo test

# Verificación estática
cargo clippy --all-targets

# Iniciar en modo desarrollo
cargo tauri dev

# Compilar binario de producción
cargo tauri build
```

---

## Releases y Auto-Updater firmado

Yomiori incluye `tauri-plugin-updater` configurado con firma criptográfica Ed25519 apuntando a `GitHub Releases` (`latest.json`).

### Publicar una nueva versión

1. Actualiza la versión en `Cargo.toml` y `tauri.conf.json` (ej. `0.2.0`).
2. Haz commit de los cambios y crea el tag correspondiente:
   ```bash
   git tag v0.2.0
   git push origin main --tags
   ```
3. El workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) compila los instaladores firmados (Windows, macOS y Linux), genera `latest.json` y crea un **Draft Release** en GitHub.
4. Revisa las notas del Draft Release en GitHub y pulsa **Publish release**. A partir de ese momento, las instalaciones existentes detectarán y podrán instalar la actualización firmada desde **Ajustes → Actualizaciones**.

---

## Documentación del proyecto

- [Modo Cine de manga y manhwa](docs/MODO_CINE.md) incluye el flujo, las funciones de los scripts, el formato de la secuencia y las pruebas de regresión.
- [Diagnóstico de viñetas](docs/MANGA_CINE.md) explica cómo revisar los recortes, interpretar el mapa y regenerar un capítulo.
- [Arquitectura del sistema](docs/ARCHITECTURE.md): visión general, diagrama de flujo IPC/HTTP, seguridad del proxy y ciclo de persistencia.
- [Referencia completa de funciones](docs/FUNCTION_REFERENCE.md): especificación detallada de **cada módulo, comando Tauri y función** en Rust y JavaScript.
- [Guía de fuentes personalizadas](docs/CUSTOM_SOURCES.md): esquema de `CustomSourceScript` (HTML, Feeds y JSON API) y ejemplos listos para usar.
