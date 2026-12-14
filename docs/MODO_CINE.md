# Modo Cine · Referencia técnica de Yomiori 0.1.5

Esta guía cubre la preparación offline, la reproducción y las pruebas de manga y manhwa. Para interpretar el mapa de colores en la aplicación, consulta [Diagnóstico de manga](MANGA_CINE.md).

## Por dónde empezar una revisión

| Síntoma | Primera comprobación | Funciones que conviene revisar |
| --- | --- | --- |
| Se muestra una página completa | Distingue una ilustración única del alejamiento final. En manga compara `panelSectionCount` y `detection` con la página original. | `detect_manga_panels`, `partition`, `axis_cut`, `_materialize` |
| Una línea del diagnóstico atraviesa un globo | Comprueba la región protegida antes del corte y a qué máscara se asignó después. | `enclosed_text`, `text_regions`, `detect_manga_bubbles`, `_materialize` |
| El mapa está bien, pero la cámara recorta texto | Compara la imagen WebP, las coordenadas de la capa, `focusBounds` y el tamaño del visor. Prueba también la cámara clásica. | `buildCameraPlan`, `transform`, `evaluateCamera`, `_renderClassic` |
| Un corte de manhwa separa una ilustración | Inspecciona la tira unida y los límites verticales antes del recorte de márgenes. | `stitch_vertical_strip`, `detect_panels`, `split_oversized_span` |
| Se avanza antes de terminar de leer | Distingue la duración exportada del ritmo elegido en el reproductor. Repite a 1× sin freno de lectura. | `detect_residual_text_stops`, `estimate_residual_text_bonus_ms`, `_pacingMultiplier`, `_tick` |
| Faltan imágenes o se ven recortes anteriores | Comprueba que cada `src` exista en el capítulo, que el ejecutable auxiliar esté actualizado y que se haya regenerado el análisis. | `resolve_analyzer_command`, `load_motion_timeline`, `renderReaderContent`, `_mountPanel` |
| Falta el botón Diagnóstico | Comprueba que sea manga y que alguna página tenga `diagnosticSrc`. Los análisis antiguos se pueden reproducir sin ese campo. | `render_diagnostic`, `build_manga_timeline`, `_buildDom`, `_toggleDiagnostic` |

## Recorrido de un capítulo

```mermaid
flowchart TD
    A[Preparar Cine o volver a analizar] --> B[analyze_chapter_motion]
    B --> C{select_analyzer_mode}
    C -->|webtoon| D[analyze_chapter.py · tira vertical]
    C -->|manga| E[analyze_manga.py · páginas]
    E --> F[manga_geometry.py · regiones protegidas y cortes]
    F --> G[Máscaras validadas y orden de lectura]
    D --> H[WebP y motion/timeline.json]
    G --> H
    H --> I[get_motion_timeline]
    I --> J[YomioriMotionPlayer]
    J --> K[Cámara inteligente o clásica]
    J --> L[Diagnóstico de manga]
```

1. En [ui/app.js](../ui/app.js), `motionChapterKey` construye la clave `sourceId::chapterId`. `runMotionAnalysisForChapter` inicia la tarea. `bindMotionProgress` consume el evento `motion-progress` y `renderMotionProgressMarkup` muestra el estado o error.
2. En [src/main.rs](../src/main.rs), `analyze_chapter_motion` evita trabajos simultáneos para el mismo capítulo. `run_motion_analysis` localiza la descarga, ejecuta el analizador, interpreta su progreso y comprueba que el JSON se pueda cargar al terminar.
3. En [src/offline.rs](../src/offline.rs), `select_analyzer_mode` elige `webtoon` para manhwa y `manga` para manga. En series mixtas consulta `default_mode` de la descarga. Las novelas quedan fuera de este flujo. `resolve_analyzer_command` prioriza el ejecutable junto a la aplicación y, si falta, busca el script de Python y su entorno virtual.
4. Para capítulos preparados, `list_motion_ready_chapters` consulta `has_motion_timeline`. La presencia del archivo no garantiza que todas sus imágenes estén completas. `get_motion_timeline` usa `load_motion_timeline` para leer el JSON y añadir `offlineBase` en memoria.
5. `renderReaderContent` monta el reproductor y usa `proxyImg` para las imágenes locales. En manga se añade una revisión a las URL para evitar recortes en caché. `destroyMotionPlayer` libera el reproductor al cambiar de capítulo o salir.

## Scripts de Python

Todos viven en [scripts/motion_analyzer](../scripts/motion_analyzer/). Procesan imágenes locales con NumPy, Pillow y OpenCV. El recuento de glifos es una estimación visual. No transcribe el texto ni reconoce personajes.

### Entrada, salida y compilación

| Archivo y función | Responsabilidad |
| --- | --- |
| [cli.py](../scripts/motion_analyzer/cli.py) · `configure_utf8_stdio`, `main` | Configura la consola en UTF-8, consume `--mode` y delega los argumentos restantes. Sin modo explícito usa `webtoon`. |
| Ambos analizadores · `main`, `load_chapter_pages` | Cargan el capítulo en el orden de `content.json`. Si falta el manifiesto, buscan imágenes por nombre. Cada `main` organiza su detección y exportación. |
| Ambos analizadores · `emit_progress`, `save_webp_rgb`, `save_webp_rgba` | Escriben `PROGRESS:porcentaje:mensaje` en la salida estándar y guardan las imágenes opacas o con transparencia. |
| [build_sidecar.py](../scripts/motion_analyzer/build_sidecar.py) · `detect_rust_host_triple`, `main` | Obtiene el destino de Rust o usa `--target`. Empaqueta la CLI y los analizadores con PyInstaller en `binaries/yomiori-motion-analyzer-<destino>`, con extensión `.exe` en Windows. |

### Manhwa · [analyze_chapter.py](../scripts/motion_analyzer/analyze_chapter.py)

| Función | Entrada, decisión y resultado |
| --- | --- |
| `stitch_vertical_strip` | Normaliza el ancho de las imágenes y las une verticalmente para detectar escenas que atraviesan archivos. El ancho máximo predeterminado es 960 px. |
| `detect_panels`, `split_oversized_span`, `trim_horizontal_margins` | Buscan separaciones en la tira, subdividen regiones muy altas por zonas de baja variación y ajustan los márgenes laterales. Producen objetos `PanelItem`. |
| `detect_bubbles` | Localiza candidatos de diálogo y devuelve objetos `BubbleBox` con coordenadas relativas al panel, máscara, densidad y recuento estimado de glifos. |
| `detect_residual_text_stops` | Si no hay globos, estima tiempo adicional y hasta tres paradas de lectura. Cada parada incluye `atMs`, `holdMs` y el centro vertical normalizado `cy`. |
| `build_panel_assets_and_timeline` | Exporta fondo y globos por panel. Con alto/ancho ≥ 1,45 propone `pan-down`. Para los demás alterna acercamiento y alejamiento clásicos. Calcula duración, entradas y puntos de pausa. |

La cámara inteligente reúne diálogos próximos que caben en el visor. En paneles altos con globos limita la altura inicial a dos pantallas para evitar desplazamientos bruscos. En escenas sin globos que caben completas, el zoom va del 96 % al 100 % del tamaño ajustado para mantener visibles los créditos junto al borde.

### Manga · [manga_geometry.py](../scripts/motion_analyzer/manga_geometry.py)

| Función | Decisión que controla |
| --- | --- |
| `runs` | Convierte una secuencia booleana en intervalos contiguos con extremo final excluido. |
| `aligned_letters` | Busca componentes de tamaño comparable alineados en filas o columnas. Ayuda a descartar falsas detecciones en caras o ropa. |
| `enclosed_text`, `text_regions` | Protegen áreas claras u oscuras con letras y grupos de caracteres fuera de globos. Estas zonas pueden permanecer integradas en el dibujo. |
| `axis_cut` | Compara franjas claras, separadores negros y líneas compartidas. Usa continuidad, contraste y bordes vecinos para evitar cortar espacios vacíos dentro del dibujo. |
| `partition` | Compara cortes horizontales y verticales y subdivide regiones. Calcula los mínimos sobre cada bloque, con un piso de 32 px y un máximo de ocho niveles. |
| `diagonal` | Busca pares de segmentos inclinados mediante Canny y Hough. Comprueba el contraste y la uniformidad entre ambos antes de devolver una máscara. |

### Manga · [analyze_manga.py](../scripts/motion_analyzer/analyze_manga.py)

| Función | Decisión que controla |
| --- | --- |
| `resize_page`, `detect_gutter_style`, `maybe_split_spread` | Normalizan el lado mayor a un máximo de 1280 px por defecto, estiman el color del margen y separan dobles páginas solo cuando existe una división central clara. |
| `_gutter_binary_mask`, `_ink_binary_mask`, `_trim_outer_page_margins` | Distinguen margen y contenido según el fondo y delimitan el área activa. |
| `detect_manga_panels` | Detecta regiones protegidas antes de dividir la página, coordina los cortes rectos y prueba refinamientos diagonales o por contorno. |
| `_try_diagonal_contour_split` | Busca regiones cerradas desde el borde del bloque. Exige al menos dos contornos y un mínimo del 78 % de cobertura de tinta antes de repartir píxeles por distancia. |
| `_materialize` | Asigna cada región protegida a la máscara con mayor cobertura. Comprueba tamaño, contraste, cobertura y pertenencia única. Genera los recortes `MangaPanel` y su área de enfoque. |
| `_panel_core_geom`, `sort_manga_panels_rtl`, `sort_manga_bubbles_rtl` | Ordenan los elementos por bandas de arriba abajo y de derecha a izquierda. El núcleo de la máscara reduce la influencia de esquinas diagonales. |
| `detect_manga_bubbles` | Se ejecuta sobre la página para proteger contenido y sobre cada viñeta para animar globos. Recorta la máscara del globo a la de su viñeta y descarta candidatos que pierden más del 3 % de su área. |
| `estimate_residual_text_bonus_ms`, `compute_panel_focus` | Estiman tiempo adicional para texto integrado y calculan el centro y la escala de referencia para la cámara clásica. |
| `render_diagnostic`, `build_manga_timeline` | Generan la vista numerada, capas WebP, secuencia de viñetas y globos, puntos de lectura y vista final de conjunto en páginas con varias viñetas. |

Si falla la validación de los refinamientos, el analizador intenta conservar los cortes rectos. Si tampoco son válidos, mantiene la página completa. La cobertura garantiza la integridad geométrica del área procesada, pero una frontera puede seguir siendo narrativamente incorrecta.

## Contrato de `motion/timeline.json`

| Campo | Interpretación |
| --- | --- |
| `version`, `mode`, `panels` | Formato 1. Con `mode: "manga-page"` cada elemento es una página. El exportador de manhwa omite `mode` y cada elemento es un panel vertical. |
| `panelCount`, `sectionCount`, `bubbleCount` | En manga, el primero cuenta páginas y el segundo cuenta viñetas. En manhwa, el primero cuenta paneles. El tercero cuenta globos animados. |
| `startMs`, `endMs`, `beats` | Tiempos absolutos desde el inicio del capítulo. `durationMs` es la duración de una unidad. |
| `layers[].enterMs`, `camera.keyframes[].atMs`, `camera.textStops[].atMs` | Tiempos locales a la unidad. Para compararlos con la barra de reproducción hay que sumar `startMs`. |
| `layers[].role`, `src` | Fondo `bg`, viñeta `panel` o globo `bubble`. La ruta es relativa al capítulo. En manga, cada viñeta precede a sus globos. El reproductor usa ese orden para asociarlos. |
| `x`, `y`, `w`, `h`, `focusBounds` | Posición y tamaño en píxeles del panel de manhwa o de la página de manga. La transparencia delimita la máscara real. El enfoque opcional es una lista de cuatro valores en el mismo sistema de coordenadas. |
| `detection`, `diagnosticSrc` | Método por viñeta de manga (`axis`, `diagonal`, `contour`, `page` o `fallback`) y ruta de diagnóstico por página. Una página única válida usa `page`. Un análisis descartado usa `fallback`. |

## Cámara, transiciones y controles

[ui/index.html](../ui/index.html) carga los módulos de cámara y transiciones antes del reproductor. [ui/styles.css](../ui/styles.css) define el visor, las escenas superpuestas, el diagnóstico y la barra de controles.

| Módulo | Funciones y responsabilidades |
| --- | --- |
| [motion-camera.js](../ui/motion-camera.js) | `buildCameraPlan` valida dimensiones y capas, agrupa globos con `union` y genera los movimientos para el visor. `transform` limita el desplazamiento. `evaluateCamera` interpola posición y escala para un instante local. |
| [motion-transitions.js](../ui/motion-transitions.js) | `brightness` atenúa viñetas anteriores al 65 % y recupera el brillo al mostrar la página completa. `reveal` controla la entrada de capas y `fade` calcula el fundido de 240 ms. |
| [motion-player.js](../ui/motion-player.js) · montaje | `_buildDom`, `_makeBtn`, `_bindEvents` crean los controles. `_findPanelIndex`, `_preloadAround` y `_mountPanel` seleccionan y cargan la escena. `_waitingForImage` y `_finishFade` coordinan la salida de la anterior. |
| Reproducción | `_renderAt` aplica el plan o delega en `_renderClassic` y `_evalFocusKeyframes`. `_pacingMultiplier` ajusta el ritmo. `_tick` avanza el reloj y detecta los puntos de pausa sin saltárselos entre fotogramas. |
| Navegación | `play`, `pause`, `togglePlay` y `seekTo` controlan el tiempo. `_collectBeats` y `stepBeat` manejan los pasos de lectura. `stepPanel` cambia de página o panel. `_toggleDiagnostic` pausa y muestra el mapa. `destroy` cancela la reproducción y los observadores. |
| Estado y presentación | El `constructor` recibe el contenedor, la secuencia, el resolvedor de imágenes y la función de cambio de unidad. `stepMode` expone el modo por pasos. `_showBadge` muestra avisos y `formatTimeMs` formatea el reloj. `clamp` limita rangos y `easeOutCubic`, `easeInOutSine` y `easeOutBack` suavizan los movimientos clásicos. |

La cámara predeterminada es inteligente. Las preferencias se guardan en `localStorage` con `yomiori_motion_camera_style` y `yomiori_motion_reading_pace`. El ritmo admite `balanced`, `relaxed` y `off`. En paso a paso se omite el freno adaptativo. El visor respeta la preferencia de movimiento reducido.

## Cómo reproducir un problema

**Trabaja sobre una copia del capítulo.** Los dos exportadores sustituyen la carpeta `motion` elegida. Guarda la referencia anterior fuera de esa carpeta. Conserva el orden de archivos de `content.json` y anota página, instante, tamaño del visor, estilo de cámara, ritmo y versión del analizador.

Desde la raíz del repositorio, con el entorno Python preparado, sustituye las rutas de ejemplo por copias independientes.

```powershell
$py = "scripts/motion_analyzer/.venv/Scripts/python.exe"
$cli = "scripts/motion_analyzer/cli.py"
& $py $cli --mode manga "C:\Pruebas\Manga" --max-dim 1280 --debug
& $py $cli --mode webtoon "C:\Pruebas\Manhwa" --max-width 960 --debug
```

`--debug` escribe imágenes anotadas en `motion/_debug`. El mapa WebP del reproductor de manga se genera también sin esa opción. Para investigar un defecto al rellenar el fondo bajo un globo, compara otra copia con `--no-inpaint`.

| Cambio | Qué actualizar |
| --- | --- |
| Python o geometría | Ejecutar las pruebas, reconstruir el auxiliar con PyInstaller, recompilar Tauri y volver a analizar el capítulo con **↻**. Un auxiliar antiguo junto al ejecutable tiene prioridad sobre los scripts locales. |
| Cámara, transiciones o CSS | Volver a cargar la interfaz en desarrollo o recompilar la aplicación empaquetada. Se pueden reutilizar las secuencias existentes si no se necesitan nuevos campos. |
| Contrato JSON | Probar una secuencia antigua y otra recién generada. Si falta `focusBounds`, se usa el rectángulo de la viñeta. Si falta `diagnosticSrc` en todo el capítulo, el botón se oculta. |

## Pruebas de regresión y entrega

Los [comandos de comprobación en Windows](MANGA_CINE.md#comprobaciones-en-windows) cubren Python, JavaScript, Rust y la generación del auxiliar. Las dependencias de ejecución están en [requirements.txt](../scripts/motion_analyzer/requirements.txt). El empaquetado del auxiliar requiere además PyInstaller.

| Prueba | Qué protege |
| --- | --- |
| [test_manga_geometry.py](../tests/test_manga_geometry.py) | Miniviñetas, orden de lectura, separadores negros, diagonales interrumpidas, globos entre viñetas, páginas abiertas y exportación del diagnóstico. |
| [test_motion_analyzer.py](../tests/test_motion_analyzer.py) | Globos invertidos y estimaciones de lectura a partir de glifos o texto integrado. |
| [motion-camera.test.js](../tests/motion-camera.test.js) | Encuadre, créditos anchos, paradas de lectura, movimiento reducido y compatibilidad con metadatos antiguos. |
| [motion-player.test.js](../tests/motion-player.test.js) | Diagnóstico, espera de imágenes, fundidos, preferencias, pausas, cambios de velocidad y navegación. |

En la revisión de **0.1.5** pasaron 10 pruebas de Python, 14 de JavaScript y 30 de Rust. Una prueba de Rust quedó omitida. Son resultados históricos de esta versión.

Para repetir la comprobación visual en Tauri, abre **Descargas → Cine listo**. En el capítulo de manga de 21 páginas usado como referencia, la portada de la página 4 ocupa una viñeta. La página 15 conserva un globo sobre la franja negra. Las páginas 16, 17 y 18 tienen respectivamente tres, cuatro y tres viñetas. Comprueba el cambio de página con el diagnóstico abierto, la salida al reproducir y el brillo de la viñeta activa. En manhwa revisa que el zoom conserve ambos extremos de los créditos y que el recorrido vertical se detenga para leer.

Para reproducir la entrega local de Windows x64, primero compila y comprueba el ejecutable de producción. Después empaqueta el mismo binario.

```powershell
cargo tauri build --no-bundle -- --locked --offline
# Comprobar target/release/yomiori.exe antes de empaquetar.
cargo tauri bundle --ci --bundles nsis --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

El instalador local de referencia fue `Yomiori_0.1.5_x64-setup.exe` en `target/release/bundle/nsis/`. Se extrajeron y compararon mediante SHA-256 la aplicación y el analizador con los binarios de producción. No se ejecutó el instalador sobre la instalación del usuario. Para publicar actualizaciones firmadas, sigue el [flujo de publicación del proyecto](../README.md#releases-y-auto-updater-firmado).
