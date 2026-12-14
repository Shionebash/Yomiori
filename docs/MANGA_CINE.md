# Modo Cine de manga

Para localizar una función de Python o JavaScript, interpretar los campos de la secuencia o revisar manhwa, consulta la [referencia técnica de Modo Cine](MODO_CINE.md).

En **Descargas**, pulsa **Preparar Cine** o **↻** junto a **Cine listo** para regenerar un análisis anterior. El lector también admite los capítulos antiguos, que conservan sus recortes hasta que se vuelvan a analizar.

## Revisar los cortes

Abre **Cine → Diagnóstico**. La reproducción se pausa y se muestra la página completa, incluidas las viñetas aún ocultas. Los números indican el orden de lectura y los contornos de colores siguen las máscaras. El rectángulo celeste indica el encuadre de referencia y el amarillo marca los globos animados. El analizador también protege texto que queda integrado en la ilustración.

Usa **Mayús + ← / →** para recorrer páginas. Pulsa **Diagnóstico** para volver al mismo instante en pausa o **Espacio** para continuar. Si se ve una viñeta entera en el mapa pero falta un extremo al leer, revisa el encuadre. Si la línea de color atraviesa la ilustración, revisa el detector.

## Flujo y archivos

1. El comando de Tauri `analyze_chapter_motion` selecciona el modo. `scripts/motion_analyzer/cli.py --mode manga` delega en `analyze_manga.py`.
2. `manga_geometry.py` agrupa texto, busca bandas claras y oscuras por región y contrasta líneas inclinadas con el contenido del separador.
3. `analyze_manga.py` combina las divisiones con los contornos, asigna el contenido protegido, comprueba la cobertura y ordena de derecha a izquierda. Si las máscaras no son válidas, prueba los cortes rectos y finalmente conserva la página.
4. Cada capa de viñeta de `motion/timeline.json` conserva su geometría original y añade `focusBounds` como [x, y, ancho, alto] en píxeles de página y `detection` como método. Cada página incluye `diagnosticSrc`, ruta relativa al capítulo. El modo `--debug` también escribe imágenes JPEG en `motion/_debug`.
5. `ui/app.js` resuelve las imágenes locales. `ui/motion-camera.js` calcula el zoom según el visor. `ui/motion-player.js` y `ui/styles.css` muestran el mapa de diagnóstico.

## Comprobaciones en Windows

Desde la raíz del proyecto, con el entorno del analizador instalado, ejecuta estos comandos en PowerShell.

```powershell
$py = "scripts/motion_analyzer/.venv/Scripts/python.exe"
& $py -m unittest discover -s tests -p "test_*.py"
node --test tests/motion*.test.js
cargo check --locked --offline
cargo test --locked --offline
& $py scripts/motion_analyzer/build_sidecar.py
```

Para comparar versiones usa una copia del capítulo con `content.json` y sus imágenes. El analizador sustituye la carpeta `motion` de la ubicación que se le indique. La aplicación instalada necesita el ejecutable del analizador y la interfaz de la misma compilación para mostrar el botón.
