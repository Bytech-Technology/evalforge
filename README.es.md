<div align="center">

# EvalForge

**EVALUACIÓN REPRODUCIBLE PARA AGENTES DE PROGRAMACIÓN**

[English](https://github.com/Bytech-Technology/evalforge/blob/main/README.md) · **Español**

<p>
  <a href="https://github.com/Bytech-Technology/evalforge/actions/workflows/ci.yml"><img src="https://github.com/Bytech-Technology/evalforge/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/evalforge-cli"><img src="https://img.shields.io/npm/v/evalforge-cli.svg" alt="npm"></a>
  <a href="https://github.com/Bytech-Technology/evalforge/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.12-339933?logo=node.js&logoColor=white" alt="Node.js >= 22.12"></a>
</p>

**Un arnés de evaluación local para agentes de programación.**

Definí tareas reproducibles contra repositorios reales, ejecutá cualquier agente en sandboxes aislados, calificá el resultado con checks ejecutables y convertí cada trial en evidencia: aprobado/reprobado, checks, diff completo, transcript, tokens, latencia y costo — en tu terminal y en un reporte HTML autocontenido.

EvalForge es agnóstico al agente y corre por completo en tu máquina. Incluye adaptadores para **APIs compatibles con OpenAI** (OpenAI, OpenRouter, Ollama, vLLM, …), **cualquier agente de programación con CLI** (OpenCode, Claude Code, Codex, Aider, tu propio script) y dos agentes de referencia — `oracle` y `noop` — que verifican que tu benchmark sea resoluble y discriminante antes de gastar un solo token. Está publicado en npm como [`evalforge-cli`](https://www.npmjs.com/package/evalforge-cli): empezá con un solo comando, sin instalar nada.

</div>

```bash
# 1. Crear un proyecto de ejemplo ejecutable en ./mi-benchmark (un paquete Node.js chico con un bug + una tarea)
npx evalforge-cli init mi-benchmark
cd mi-benchmark

# 2. Inspeccionar la configuración, las tareas y los repositorios
npx evalforge-cli validate

# 3. Ejecutar todos los agentes configurados en todas las tareas
npx evalforge-cli run

# 4. Abrir el reporte del último run guardado
npx evalforge-cli report --open
```

¿Preferís el directorio actual? `npx evalforge-cli init` (sin argumento de directorio) crea el proyecto en `.`.

---

## Índice

<details>
<summary>Explorar la documentación</summary>

- [Por qué EvalForge](#por-qué-evalforge)
- [Inicio rápido](#inicio-rápido)
- [Ejemplo del mundo real](#ejemplo-del-mundo-real)
- [Cómo se ejecuta un trial](#cómo-se-ejecuta-un-trial)
- [Puntuación](#puntuación)
- [Configuración](#configuración)
- [Tareas](#tareas)
- [Agentes](#agentes)
- [Referencia de la CLI](#referencia-de-la-cli)
- [Reportes y runs guardados](#reportes-y-runs-guardados)
- [Runs largos: tandas, reanudación y cuota](#runs-largos-tandas-reanudación-y-cuota)
- [Comparar runs y compuertas de CI](#comparar-runs-y-compuertas-de-ci)
- [Modelo de seguridad y aislamiento](#modelo-de-seguridad-y-aislamiento)
- [API programática](#api-programática)
- [Desarrollo](#desarrollo)
- [Limitaciones y hoja de ruta](#limitaciones-y-hoja-de-ruta)
- [Licencia](#licencia)

</details>

---

## Por qué EvalForge

Los benchmarks de proveedores te dicen cómo puntuó un modelo en las tareas de otro. No te dicen si un agente puede arreglar *tu* bug en *tu* repositorio, a qué costo y con qué confiabilidad. EvalForge es una herramienta chica y enfocada en responder eso con números que podés defender:

| Querés saber | EvalForge te da |
| --- | --- |
| ¿El agente realmente resuelve la tarea? | Checks ejecutables (`npm test`, `pytest`, `cargo test`, lint, typecheck…) sobre el workspace final del agente. Cada check tiene su propio exit code, timeout y salida. |
| ¿Pudo aprobar haciendo trampa? | Las **rutas protegidas** (`protect:`) se restauran desde el baseline *antes* de correr los checks y *antes* de calcular el diff. Editar, borrar o agregar tests no compra un aprobado — y el diff muestra solo el trabajo que sobrevivió. |
| ¿Es confiable o tuvo suerte? | Corré `-n 5` trials por tarea y compará **pass@1 … pass@k** con el estimador insesgado, no con una única muestra afortunada. |
| ¿El benchmark en sí sirve? | `oracle` aplica el parche dorado de la tarea (debe pasar); `noop` no hace nada (debe fallar). Si esos dos no discrepan, el problema es la tarea, no el agente. |
| ¿Cuánto costó? | Uso de tokens y costo (informado o estimado) por trial y por agente con cobertura de costos, agregados en el resumen, la tabla de consola y el reporte. El costo desconocido es `—`, nunca `$0`. |
| ¿Puedo ver *por qué* falló? | Cada trial guarda la salida de cada check, el motivo de falla, las estadísticas del diff final y el transcript del agente. El reporte HTML es un solo archivo sin CDN, sin recursos externos y con todo escapado. |

Principios de diseño:

- **Local-first.** Sin cuenta, sin telemetría, sin servidor. Los runs son JSON planos en disco.
- **Reproducible.** Cada trial arranca desde una copia limpia del repositorio con un baseline git nuevo.
- **Agnóstico al agente.** Si tiene una API HTTP o una línea de comandos, se puede evaluar.
- **Honesto.** Un trial aprueba solo si el agente terminó, las rutas protegidas se restauraron y todos los checks salieron con código 0.

---

## Inicio rápido

EvalForge está publicado en npm como [`evalforge-cli`](https://www.npmjs.com/package/evalforge-cli); `npx` lo ejecuta sin instalación global. Requisitos: **Node.js 22.12 o superior** (22 o 24 LTS) y **git** disponible en el `PATH`.

```bash
# 1. Crear un proyecto de ejemplo ejecutable en ./mi-benchmark (un paquete Node.js chico con un bug + una tarea)
npx evalforge-cli init mi-benchmark
cd mi-benchmark

# 2. Inspeccionar la configuración, las tareas y los repositorios
npx evalforge-cli validate

# 3. Ejecutar todos los agentes configurados en todas las tareas
npx evalforge-cli run

# 4. Abrir el reporte del último run guardado
npx evalforge-cli report --open
```

¿Preferís el directorio actual? `npx evalforge-cli init` (sin argumento de directorio) crea el proyecto en `.`.

O instalalo globalmente:

```bash
npm install -g evalforge-cli
evalforge init mi-benchmark
cd mi-benchmark
evalforge validate
evalforge run
```

El proyecto generado no necesita API keys. `evalforge run` ejecuta la tarea de ejemplo con dos agentes incorporados:

```text
EvalForge run 20261218-012355-c25f
2 trials · 2 agents · 1 task · 1 trial per task

PASS oracle · fix-slugify t1 · 4.2s (agent 2ms) · +2 -1
FAIL noop · fix-slugify t1 · 3.9s (agent 0ms) · +0 -0
     reason: check "tests" failed

Summary · 1/2 trials passed (50.0%) in 4.3s · cost — (0/2)
Agent   Pass rate  Passed  Avg agent / total  Tokens in / out     Cost  Errors
------  ---------  ------  -----------------  ---------------  -------  ------
oracle     100.0%     1/1       2ms / 4.2s                -  — (0/1)       0
noop         0.0%     0/1       0ms / 3.9s                -  — (0/1)       0

Saved run 20261218-012355-c25f to .evalforge\runs\20261218-012355-c25f
HTML report: .evalforge\runs\20261218-012355-c25f\report.html
```

`oracle` aprobó porque el parche dorado de la tarea arregla el bug. `noop` falló porque los checks detectan un repositorio intacto. Con `-n 3` la salida de consola también incluye una sección de **pass@k**.

Ahora agregá un agente real a `evalforge.config.yaml` (ver [Agentes](#agentes)) y ejecutá:

```bash
evalforge run -a mi-agente -t fix-slugify -n 3
```

---

## Ejemplo del mundo real

[`examples/real-world/`](https://github.com/Bytech-Technology/evalforge/tree/main/examples/real-world) es una suite de tres tareas construida desde el **estado público commiteado** de dos proyectos reales: un build de sitio estático ([ML_website](https://github.com/Bytech-Technology/ML_website)) y una app Express + EJS ([toolBox](https://github.com/Bytech-Technology/toolBox)). Las tareas cubren validación de configuración y tokens sin resolver en el build, búsqueda insensible a acentos en una UI real (vistas EJS renderizadas + jsdom) y resolución de rutas de Express. Cada tarea tiene parche dorado, checks protegidos y aserciones de comportamiento.

El dataset tiene su propio repositorio: [`Bytech-Technology/evalforge-benchmarks`](https://github.com/Bytech-Technology/evalforge-benchmarks) es el hogar canónico del dataset de benchmark en crecimiento (semilla `v0.1.0` con estas tres tareas, objetivo 30 tareas). `examples/real-world/` queda como la demo autocontenida de tres tareas que se distribuye con el motor.

El run registrado con v0.2.0 el 2026-12-18 (1 trial por tarea, timeout de 300s) contra dos modelos gratuitos de OpenCode:

| Agente | Aprobadas | Tiempo promedio | Tiempo de agente promedio | Evidencia |
| --- | --- | --- | --- | --- |
| `oracle` | 3/3 | 32,5s | 239ms | Los parches dorados aplican; todos los checks pasan. |
| `noop` | 0/3 | 32,3s | 0ms | Los repositorios intactos fallan todos los checks. |
| `opencode-deepseek` | 3/3 | 1m 38s | 1m 12s | Diffs más chicos y en alcance; el agente real más rápido. |
| `opencode-big-pickle` | 3/3 | 2m 24s | 1m 58s | Arreglos correctos, 42–52s más lento por tarea con 300s. |

Ambos agentes resolvieron las tres tareas con 300s. En un run anterior con límites de 120s/180s, el agente más lento expiró en las dos tareas más grandes y el más rápido pasó — los reportes registran ambos resultados. Los números por tarea, los timings por fase, los diffs, la salida de checks y los comandos exactos están en [`examples/real-world/RESULTS.md`](https://github.com/Bytech-Technology/evalforge/blob/main/examples/real-world/RESULTS.md).

---

## Cómo se ejecuta un trial

Cada combinación `agente × tarea × trial` es un trial independiente:

1. **Sandbox.** El directorio `repo` de la tarea se copia a un directorio temporal nuevo. Nunca se copian `.git`, `.evalforge`, `node_modules`, el `tasksDir`/`runsDir` del proyecto, las rutas de `sandbox.exclude` ni los archivos `.env*` secretos. Si `sandbox.linkNodeModules` está habilitado y el repo tiene `node_modules`, se enlaza simbólicamente (no se copia) dentro del sandbox.
2. **Baseline git.** Se inicializa un repositorio git nuevo dentro del sandbox y se commitea el árbol copiado como baseline. Tu repositorio real nunca se toca.
3. **Setup (opcional).** Cada comando de la lista `setup` de la tarea corre en el sandbox. Si uno falla o expira, el trial falla de inmediato sin invocar al agente. Cuando el setup termina bien, el estado resultante pasa a ser el nuevo baseline, así los archivos generados no ensucian el diff.
4. **Agente.** El adaptador configurado corre con el prompt de la tarea, dentro del sandbox, acotado por un timeout (al expirar se mata el árbol de procesos). Los adaptadores devuelven un estado (`completed`, `error`, `timeout`) y un transcript.
5. **Protect.** Cada ruta de `protect` se restaura al baseline: el índice se resetea al baseline para esas rutas, el worktree se hace checkout desde él y se eliminan los archivos no trackeados/ignorados que estén dentro. Esto también vence a un agente que commitea sus cambios: la restauración se ancla al SHA del commit baseline, no a `HEAD`.
6. **Diff.** El sandbox se stagea (`git add -A`, por lo que las reglas de `.gitignore` siguen aplicando) y se compara contra el commit baseline. El resultado registra archivos modificados, inserciones, eliminaciones, archivos binarios y un parche unificado por archivo (truncado a 24 KiB / 400 líneas por archivo). El diff se mide **antes** de correr los checks, así los artefactos que generan (`dist/`, `coverage/`, logs) nunca se filtran al diff del agente.
7. **Checks.** Cada comando de check corre secuencialmente desde la raíz del sandbox a través del shell del sistema (`cmd.exe` en Windows, `/bin/sh` en el resto) con su propio timeout. Los checks corren uno tras otro aunque uno anterior falle, para que el reporte muestre el panorama completo. Los checks corren *después* de `protect` y del `diff`.
8. **Calificar, registrar, limpiar.** El trial aprueba o falla, el sandbox se elimina (salvo que uses `--keep-sandboxes`) y el resultado se reporta mediante los eventos de progreso. Cada trial registra además tiempos por fase (`timings`: `sandboxMs`, `setupMs`, `agentMs`, `protectMs`, `diffMs`, `checksMs`), para que la latencia del agente no se confunda con el overhead del harness.

Mientras un run está en curso, una TTY muestra una línea de progreso que se redibuja con los trials activos y su fase actual; en pipes y CI EvalForge imprime una línea `START` por trial. Usá `--quiet` para ocultar el progreso en vivo y conservar solo los resultados y el resumen.

Los trials corren en un pool de workers acotado (`-j/--concurrency`, 2 por defecto), así los agentes lentos no bloquean el run completo.

---

## Puntuación

Un trial **aprueba** si y solo si se cumplen las tres condiciones:

1. El agente terminó con estado `completed` (no `error`, no `timeout`).
2. Todas las rutas de `protect` se restauraron correctamente (si `protect` está configurado).
3. Todos los checks salieron con código `0` y no expiraron.

Los checks que fallan después de un agente `completed` son *fallas de la tarea*, no errores del agente. En el resumen, `errors` cuenta solo los trials donde el agente falló o expiró, o donde el harness falló antes/alrededor del agente (por ejemplo, un comando de `setup` fallido).

### pass@k

Con `-n N` trials por tarea, EvalForge reporta una estimación insesgada por agente, promediada sobre todas las tareas que tienen al menos `k` trials:

```
pass@k = 1 - C(n - c, k) / C(n, k)
```

donde `n` es la cantidad de trials de una tarea y `c` cuántos aprobaron. Por ejemplo, 2 aprobados de 3 trials dan `pass@1 = 66.7%` y `pass@2 = 100.0%` (con tres trials, al muestrear dos siempre entra al menos uno aprobado). Los valores se redondean a cuatro decimales en el resumen JSON. Con un trial por tarea solo existe `pass@1` y el panel de pass@k se omite.

Los porcentajes que se muestran como *pass rate* son simplemente `aprobados / trials`.

---

## Configuración

EvalForge busca `evalforge.config.yaml`, `evalforge.config.yml` o `evalforge.config.json` en el directorio actual (en ese orden de prioridad), o recibe `-c/--config <ruta>`. Las tareas se definen aparte en `tasksDir` y se referencian por id.

```yaml
version: 1

tasksDir: tasks                  # por defecto: tasks
runsDir: .evalforge/runs         # por defecto: .evalforge/runs

defaults:
  trials: 1                      # 1..50, por defecto 1
  concurrency: 2                 # 1..32, por defecto 2
  timeoutSec: 300                # timeout del agente, por defecto 300
  setupTimeoutSec: 300           # por comando de setup, por defecto 300
  maxOutputChars: 20000          # tope de transcript / salida de checks, 500..500000

sandbox:
  linkNodeModules: true          # enlaza el node_modules del repo dentro del sandbox
  exclude:                       # rutas extra (relativas a la raíz del proyecto) que nunca se copian
    - fixtures/large-cache

agents:
  oracle:
    adapter: oracle
  noop:
    adapter: noop
  mi-agente:
    adapter: openai
    model: gpt-4.1-mini
    quota:                       # opcional, todos los adaptadores lo soportan (ver Agentes)
      mode: stop
```

**Precedencia del timeout del agente:** `--timeout` (CLI) → `task.timeoutSec` → `timeoutSec` del agente → `defaults.timeoutSec` → 300 s.
**Timeout de los checks:** `check.timeoutSec` → `defaults.timeoutSec` → 300 s.

Las rutas de la configuración (`tasksDir`, `runsDir`, `sandbox.exclude`) se resuelven relativas al directorio que contiene el archivo de configuración.

---

## Tareas

Cada tarea es un archivo YAML o JSON colocado directamente en `tasksDir` (por ejemplo `tasks/fix-slugify.yaml`). Los ids de tarea deben ser únicos en todo el proyecto.

```yaml
id: fix-slugify                    # minúsculas, dígitos, '-' o '_'
name: slugify sin guiones al principio ni al final
description: >-                    # opcional, visible en las herramientas
  Un pequeño módulo auxiliar produce slugs con guiones sobrantes en ambos extremos.
repo: app                          # directorio del repositorio, relativo a la raíz del proyecto (por defecto: ".")
prompt: |                          # el prompt exacto que recibe el agente
  El repositorio en app/ es un paquete Node.js pequeño. Su suite de tests está fallando...
setup:                             # comandos opcionales que corren antes del agente (shell, en el sandbox)
  - npm ci --ignore-scripts
checks:                            # al menos uno; todos deben salir con código 0
  - name: tests
    command: npm test
  - name: typecheck
    command: npm run typecheck
    timeoutSec: 90
timeoutSec: 120                    # override opcional del timeout del agente para esta tarea
tags: [sample, bugfix, javascript] # usados por los filtros --tag
goldenPatch: fix-slugify.patch     # opcional, relativo a este archivo de tarea; lo requiere el adaptador oracle
protect:                           # rutas opcionales que se restauran al baseline antes de los checks y del diff
  - test
```

| Campo | Requerido | Por defecto | Notas |
| --- | --- | --- | --- |
| `id` | sí | — | `^[a-z0-9][a-z0-9_-]*$`, único. |
| `name` | sí | — | Título legible por humanos. |
| `description` | no | `""` | Texto libre. |
| `repo` | no | `.` | Relativo a la raíz del proyecto. |
| `prompt` | sí | — | Se envía tal cual al agente. |
| `setup` | no | `[]` | Comandos de shell que corren en el sandbox antes del agente; si uno falla, el trial falla. |
| `checks` | sí | — | Uno o más `{ name, command, timeoutSec? }`; todos deben salir bien. |
| `timeoutSec` | no | — | Timeout del agente para esta tarea. |
| `tags` | no | `[]` | Se filtran con `--tag <tag>` (una tarea coincide si tiene *alguno* de los tags elegidos). |
| `goldenPatch` | no | — | Archivo de parche que aplica el agente `oracle`; ruta relativa al archivo de tarea. |
| `protect` | no | `[]` | Pathspecs relativos (sin rutas absolutas, sin `..`, sin `.git`, sin `*`/`**`/`:` al inicio del pathspec); un error de tipeo falla ruidosamente en vez de proteger nada en silencio. |

### Cómo escribir buenas tareas

- **Partí de una falla real.** Copiá el estado del repositorio *antes* del arreglo, apuntá `repo` ahí y escribí el prompt como un issue: síntomas, archivos, comportamiento esperado. No filtres la solución.
- **Hacé que los checks sean decisivos.** Preferí la suite de tests real del proyecto más typecheck/lint. Un check que pasa con `noop` no protege nada.
- **Protegé los tests.** Si los agentes pueden ver o editar tests, listá su directorio en `protect` para que la calificación use siempre los originales. Usá pathspecs acotados al árbol relevante (por ejemplo `test`, `src/**/*.test.ts`).
- **Probalo con `oracle` y `noop`.** Exportá el arreglo de referencia con `git diff > tasks/fix.patch`, configurá `goldenPatch` y corré:
  ```bash
  evalforge run -a oracle -a noop
  ```
  Una tarea sana tiene `oracle` aprobando y `noop` fallando. Si `oracle` falla, la tarea es irresoluble tal como está especificada; si `noop` aprueba, los checks son demasiado débiles.
- **Medí confiabilidad.** Usá `-n 3` a `-n 5` para los números finales y mirá pass@k, no solo pass@1.
- **Mantené el setup determinista.** Fijá versiones de instalación, evitá la red cuando sea posible y recordá que el setup corre una vez por trial dentro del sandbox.

### Varias tareas y repositorios

Un proyecto puede contener muchas tareas, cada una apuntando a su propio `repo` (una copia de fixtures por tarea, un benchmark de repositorios reales clonados junto a la configuración, etc.). Filtrá los runs por id o tag:

```bash
evalforge run -t fix-slugify -t fix-parser
evalforge run --tag bugfix --tag python -a mi-agente -n 3 -j 4
```

---

## Agentes

Los agentes se declaran bajo `agents:` como un nombre mapeado a la configuración de un adaptador. Todos los adaptadores aceptan un `timeoutSec` opcional.

### `oracle`

Aplica el `goldenPatch` de la tarea con `git apply --whitespace=nowarn --ignore-whitespace` dentro del sandbox. Falla con un mensaje claro si la tarea no tiene `goldenPatch`. Usalo como chequeo de sanidad del benchmark.

```yaml
agents:
  oracle:
    adapter: oracle
```

### `noop`

No hace nada y termina. El resultado esperado en una tarea sana es que falle al menos un check.

```yaml
agents:
  noop:
    adapter: noop
```

### `command` — envolver cualquier agente CLI

Lanza un ejecutable dentro del sandbox y trata el exit code `0` como `completed`. Los argumentos, el entorno y el directorio de trabajo están totalmente controlados:

```yaml
agents:
  mi-agente-cli:
    adapter: command
    command: mi-agente         # se resuelve en el PATH; los shims .cmd/.bat funcionan en Windows
    args:
      - "--prompt"
      - "{prompt}"
      - "--cwd"
      - "{workdir}"
      - "--print"              # modo no interactivo, auto-aprobar ediciones, etc.
```

Placeholders disponibles en `args`:

| Placeholder | Valor |
| --- | --- |
| `{prompt}` | El prompt de la tarea. |
| `{workdir}` | Ruta absoluta del sandbox del trial (también es el cwd del proceso). |
| `{taskId}` | El id de la tarea. |
| `{trial}` | Número de trial, empezando en 1. |

Variables de entorno inyectadas en el proceso hijo (además del entorno heredado):

| Variable | Valor |
| --- | --- |
| `EVALFORGE_PROMPT` | El prompt de la tarea. |
| `EVALFORGE_TASK_ID` | El id de la tarea. |
| `EVALFORGE_WORKDIR` | La ruta del sandbox. |
| `EVALFORGE_TRIAL` | Número de trial, empezando en 1. |

Notas:

- Los argumentos se pasan sin shell y se escapan correctamente, incluso en shims `.cmd` de Windows. Los prompts con `&`, `|`, `<`, `>` o comillas son seguros.
- **Windows:** los CLIs instalados con npm corren a través de un shim `.cmd`, y `cmd.exe` no puede recibir argumentos con saltos de línea. Mantené los prompts de tarea en una sola línea (YAML `prompt: >-`) o envolvé el CLI en un script; ver [la guía de adaptadores](https://github.com/Bytech-Technology/evalforge/blob/main/docs/adapters.md#windows-cmd-shims-and-line-breaks).
- El proceso corre con stdin cerrado, así que el agente debe ejecutarse de forma no interactiva (por ejemplo con flags de auto-aprobación). Usá el modo no interactivo del agente.
- stdout y stderr se capturan (con tope de 512 KB cada uno) y se convierten en el transcript del trial; los procesos largos y sus hijos se matan al expirar el timeout. La salida extensa se trunca conservando la cabeza y la cola, y los últimos 500 caracteres de stderr (o stdout) quedan como `agentOutcome.outputTail` y se agregan a `error` como `Output tail:` en fallas y timeouts, para que los mensajes de cuota/rate-limit al final de un log sigan visibles.
- Los exit codes distintos de cero se reportan como `error` con el código y la señal; cero es `completed`.

Abajo hay patrones comunes. Verificá los flags actuales de cada herramienta y recordá que el agente debe poder editar archivos dentro del sandbox sin pedir confirmación.

```yaml
agents:
  # OpenCode
  opencode:
    adapter: command
    command: opencode
    args: ["run", "{prompt}"]

  # Claude Code (no interactivo, auto-aprobar ediciones)
  claude-code:
    adapter: command
    command: claude
    args: ["-p", "{prompt}", "--permission-mode", "acceptEdits"]

  # OpenAI Codex CLI
  codex:
    adapter: command
    command: codex
    args: ["exec", "--full-auto", "{prompt}"]

  # Aider
  aider:
    adapter: command
    command: aider
    args: ["--yes-always", "--no-auto-commits", "--message", "{prompt}"]
```

Las API keys o la configuración que necesiten esos CLIs se heredan de tu entorno. EvalForge pasa el prompt como argumento real (o vía `EVALFORGE_PROMPT`), así que envolvés el CLI en tu propio script si necesitás lógica personalizada:

```yaml
  custom:
    adapter: command
    command: node
    args: ["./scripts/run-agent.mjs"]
    # scripts/run-agent.mjs lee process.env.EVALFORGE_PROMPT y cwd = sandbox
```

> El adaptador `command` no aporta uso de tokens ni costo; esas columnas muestran `-` y `— (0/N)` (costo desconocido, no `$0`). El exit code 0 se interpreta como "completed".

### `openai` — chat completions compatible con OpenAI, con herramientas de archivos

Corre un loop de agente completo contra cualquier endpoint que implemente `POST {baseUrl}/chat/completions` con `tools` / `tool_calls` al estilo OpenAI. Eso incluye OpenAI, OpenRouter, Groq, Together, Fireworks, Ollama local (`http://localhost:11434/v1`), vLLM, LM Studio y gateways.

```yaml
agents:
  gpt:
    adapter: openai
    model: gpt-4.1-mini
    apiKeyEnv: OPENAI_API_KEY          # por defecto: OPENAI_API_KEY
    maxSteps: 24                       # 1..200, por defecto 24
    maxOutputTokens: 4096              # opcional -> max_tokens
    temperature: 0.2                   # opcional, 0..2
    pricing:                           # opcional, USD por millón de tokens
      inputPerMillion: 0.4
      outputPerMillion: 1.6
    timeoutSec: 180                    # opcional, timeout del agente por trial

  openrouter-sonnet:
    adapter: openai
    baseUrl: https://openrouter.ai/api/v1
    apiKeyEnv: OPENROUTER_API_KEY
    model: anthropic/claude-sonnet-4.5
    headers:                           # headers extra opcionales
      HTTP-Referer: https://example.com
      X-Title: EvalForge
    pricing:
      inputPerMillion: 3
      outputPerMillion: 15

  local-qwen:
    adapter: openai
    baseUrl: http://localhost:11434/v1
    model: qwen2.5-coder:14b
    # Sin apiKeyEnv configurada: la petición se envía sin header Authorization.
```

Cómo funciona el loop:

- Los mensajes arrancan con un system prompt corto (trabajar dentro del repo, inspeccionar antes de editar, escribir el contenido completo de los archivos, mantener cambios mínimos, no tocar `.git` ni `node_modules`, terminar con un resumen y sin tool calls) seguido del prompt de la tarea.
- Al modelo se le ofrecen cuatro herramientas de función: `list_files`, `read_file` (con `startLine`/`endLine` opcionales), `write_file` (contenido completo) y `delete_file`.
- **Las herramientas están enjauladas en el workspace del trial.** Se rechazan rutas absolutas, escapes con `..` y symlinks que salgan del workspace. Se rechazan escrituras y borrados dentro de `.git`, `node_modules` y `.evalforge`. Los errores de herramienta se devuelven al modelo como resultado para que pueda recuperarse. `list_files` omite `.git`, `node_modules`, `.evalforge`, `dist` y `coverage`; `read_file` trunca a 60.000 caracteres.
- El `usage.prompt_tokens` / `usage.completion_tokens` de cada respuesta se suma a lo largo de los pasos. Si `pricing` está configurado, `costUsd` se calcula como `inputTokens / 1e6 * inputPerMillion + outputTokens / 1e6 * outputPerMillion` y se marca `costSource: "estimated"`, que alimenta `estimatedCost` en resúmenes y comparaciones. Sin `pricing`, el costo queda desconocido (totales `null`, `— (N/M)` en los reportes) en vez de convertirse en `$0`.
- El loop termina cuando el modelo responde sin tool calls. Falla con estado `error` si el modelo supera `maxSteps` sin una respuesta final, ante respuestas no-2xx (con el mensaje de error de la API), ante JSON inválido o cuando no hay `choices[0].message`.
- Los timeouts se aplican al trial completo (`AbortSignal.timeout`), no solo por request.
- La API key se lee de la variable de entorno indicada por `apiKeyEnv` en tiempo de ejecución. Si no está seteada, la petición se envía **sin** header `Authorization` — útil para servidores locales, y `evalforge validate` imprime una advertencia. La key nunca se escribe en la configuración, los transcripts ni los reportes.

El transcript lista cada paso de forma concisa (`[step 1] tool read_file src/text.js -> ok`, `[step 2] assistant: …`, `[final] …`), y el JSON completo del run es lo que alimenta el reporte HTML.

### Política de cuota y rate-limit (todos los adaptadores)

Los benchmarks largos contra tiers gratuitos o APIs con rate-limit se cortan a mitad de camino. Cualquier agente — `command`, `openai`, `oracle` o `noop` — acepta un bloque `quota` opcional que reconoce los resultados por rate-limit y decide qué hacer con ellos:

```yaml
agents:
  opencode-free:
    adapter: command
    command: opencode
    args: ["run", "--auto", "--model", "opencode/deepseek-v4.1-flash-free", "{prompt}"]
    timeoutSec: 300
    quota:
      pattern: 'free[-_. ]?(?:usage[-_. ]?)?limit|quota|rate[ _-]?limit|too many requests|\b429\b'  # por defecto
      flags: "i"                 # por defecto
      mode: wait                 # stop (por defecto) | wait
      cooldownSec: 60            # por defecto 60: espera entre probes/reintentos en modo wait
      maxWaitSec: 1800           # opcional: deja de esperar y pausa el run al agotar este presupuesto
      probe:                     # opcional: sale con 0 cuando la cuota se recuperó (corre en la raíz del proyecto)
        command: opencode
        args: ["run", "--auto", "--model", "opencode/deepseek-v4.1-flash-free", "Reply with exactly: OK"]
        timeoutSec: 150
```

| Campo | Por defecto | Significado |
| --- | --- | --- |
| `pattern` | `DEFAULT_QUOTA_PATTERN` (ver arriba) | Expresión regular que se compara contra el resultado fallido del agente. Debe compilar. |
| `flags` | `"i"` | Flags de RegExp (por ejemplo `"i"`, `"im"`). `validate` rechaza flags inválidos. |
| `mode` | `"stop"` | `stop` pausa el run apenas ve un resultado de cuota; `wait` duerme, sondea y reintenta el trial. |
| `cooldownSec` | `60` | Segundos de espera antes de cada probe/reintento en modo `wait`. |
| `maxWaitSec` | sin definir | Tope opcional de espera total por trial diferido en modo `wait`; al agotarse, el run se pausa en vez de reintentar para siempre. |
| `probe` | sin definir | `{ command, args, timeoutSec }` opcional (por defecto `args: []`, `timeoutSec: 60`). Exit code `0` significa que la cuota se recuperó. |

Cómo se comporta:

- Solo se revisan resultados con estado `error` (exit distinto de cero o error del adaptador); los trials completados o con timeout nunca se convierten en eventos de cuota. El patrón se compara contra `outputTail`, después `error` y después el transcript. Los matches de longitud cero se ignoran, así que un patrón permisivo como `x*` no puede diferir todo.
- Un intento que coincide queda **diferido** (`deferred`): el trial no se evalúa (no se restauran rutas protegidas ni se corren diff o checks), queda con `status: "deferred"` y nunca se cuenta como falla. Los intentos diferidos se excluyen de pass rate, pass@k, costo, tokens y conteo de errores, se conservan como historial en `deferredAttempts` y se listan aparte en los reportes. Al reanudar o reintentar, el mismo trial se vuelve a ejecutar; lo que cuenta es el pass posterior.
- `mode: stop` guarda el checkpoint y pausa el run (exit code `3`). Los trials en vuelo terminan primero. El trial diferido queda pendiente y se reintenta con `evalforge run --resume`.
- `mode: wait` toma un lock FIFO por agente (así los trials en paralelo del mismo agente no arrasan la cuota mientras corre un probe), duerme `cooldownSec`, ejecuta `probe` si está configurado (un probe fallido sigue esperando) y reintenta el mismo trial. Cuando se agota `maxWaitSec` el run se pausa con `waitBudgetExhausted: true`, dejando otra vez el trial pendiente para `--resume`.
- En modo `wait`, un `cooldownSec` en cero exige `probe` o `maxWaitSec`; el esquema de configuración lo rechaza para que un probe faltante no genere un loop caliente.
- Sin bloque `quota` nada cambia: un exit distinto de cero es un trial fallido normal.

La receta completa para el tier gratuito de OpenCode —incluido el wrapper usado para aislar estado y el comando de probe— vive en el [repositorio evalforge-benchmarks](https://github.com/Bytech-Technology/evalforge-benchmarks). Ver [Runs largos: tandas, reanudación y cuota](#runs-largos-tandas-reanudación-y-cuota) para cómo interactúan los checkpoints y `--resume` con las pausas por cuota.

---

## Referencia de la CLI

```text
evalforge init [dir]                Crea un proyecto de ejemplo (por defecto: directorio actual)
evalforge validate [options]        Valida configuración, tareas, repositorios y parches dorados
evalforge run [options]             Ejecuta la suite del benchmark
evalforge runs [options]            Lista los runs guardados, del más nuevo al más viejo
evalforge compare <base> [candidate]  Compara dos runs guardados (por defecto: el último)
evalforge report [runId] [options]  Genera el reporte HTML de un run guardado (por defecto: el último)
```

Opciones globales: `-v, --version`, `-h, --help`.

Todos los comandos aceptan `-c, --config <ruta>` para apuntar a un archivo de configuración (si no, EvalForge busca en el directorio actual).

### `evalforge run`

| Opción | Descripción |
| --- | --- |
| `-c, --config <ruta>` | Archivo de configuración a usar. |
| `-a, --agent <nombre>` | Agente a ejecutar; repetible; por defecto: todos los configurados. |
| `-t, --task <id>` | Id de tarea a ejecutar; repetible; por defecto: todas (se combina con `--tag` por intersección). |
| `--tag <tag>` | Solo tareas que tengan este tag; repetible (una tarea coincide si tiene alguno). |
| `-n, --trials <cantidad>` | Trials por tarea y por agente (1..50); reemplaza `defaults.trials`. |
| `-j, --concurrency <cantidad>` | Máximo de trials en paralelo (1..32); reemplaza `defaults.concurrency`. |
| `--timeout <segundos>` | Override del timeout del agente para todos los trials (no afecta checks ni setup). |
| `--keep-sandboxes` | Conserva los directorios de sandbox para depurar; las rutas se registran en cada trial y se imprimen debajo de su línea de resultado. |
| `--quiet` | Oculta el progreso en vivo (líneas `START` o línea TTY). Los resultados de cada trial, el resumen y las rutas de guardado se siguen imprimiendo. |
| `--json` | Imprime solo el JSON completo del run en stdout (se suprime la salida de progreso). |
| `--report <ruta>` | Escribe el reporte HTML en una ruta personalizada (además de la copia por defecto en la carpeta del run). Se ignora mientras el run está pausado. |
| `--resume [runId]` | Retoma un run incompleto desde su checkpoint (por defecto: el run resumible más reciente). Usa el plan guardado; no se puede combinar con `-a`, `-t`, `--tag`, `-n` ni `--no-save`. |
| `--limit <cantidad>` | Procesa solo las próximas N tareas que todavía tienen trials pendientes y después pausa con un checkpoint resumible (también funciona con `--resume`). |
| `--no-save` | No guarda el run en `runsDir` (no se crea carpeta ni checkpoint; `--report` sigue funcionando cuando el run se completa). |
| `--open` | Abre el reporte HTML en el navegador por defecto al terminar el run. |

Exit codes:

- `0` — el run se completó, aunque hayan fallado trials; EvalForge es un benchmark, no una compuerta de aprobado/reprobado.
- `3` — el run está incompleto pero le queda trabajo pendiente: `--limit` llegó a su tanda o una política `quota` lo pausó. Con el guardado activo el checkpoint queda almacenado y la salida indica cómo retomar (`evalforge run --resume <runId>`); `--json` imprime el resultado parcial incluyendo `pause`.
- `1` — el run no se puede realizar: configuración faltante o inválida, agente/tarea desconocidos, ninguna tarea coincide con los filtros, opciones inválidas o en conflicto, un problema de integridad al retomar, o fallas de I/O.

### `evalforge runs`

Lista los runs guardados con hora de inicio (UTC), agentes, cantidad de trials, trials aprobados, duración y costo total con cobertura (`N/M` trials con costo; `—` si es desconocido). Los runs incompletos con checkpoint se listan debajo de la tabla (trials completados, agentes y por qué se pausaron); `--json` sigue imprimiendo solo los runs completados, del más nuevo al más viejo.

### `evalforge compare <base> [candidate]`

Compara dos runs guardados (el candidato por defecto es el último) después de verificar la compatibilidad de `suiteFingerprint`, e imprime los deltas generales, una tabla por agente con cobertura de costos y las tareas que regresaron, mejoraron, se agregaron, se quitaron o se modificaron. Si el benchmark cambió (`benchmarkChanged: true`), la salida lo advierte y la comparación por tarea se restringe a las tareas comunes y sin modificar. `--json` imprime la comparación completa; `--fail-on-regression` sale con código `1` cuando alguna tarea comparable regresó o bajó el pass rate general, y se niega a actuar como compuerta cuando la suite es incompatible salvo que se pase `--allow-incompatible-suites` (que fuerza una comparación informativa y sólo evalúa tareas comparables). Ver [Comparar runs y compuertas de CI](#comparar-runs-y-compuertas-de-ci).

### `evalforge report [runId]`

Regenera `report.html` para un run guardado (por defecto: `latest`). `-o, --output <ruta>` escribe en otro lado; `--open` lo abre en el navegador. Los ids de run se validan, así que `report` no puede usarse para leer rutas fuera de `runsDir`.

### `evalforge validate`

Carga la configuración y todas las tareas, verifica que exista cada directorio `repo` y cada archivo `goldenPatch`, advierte cuando la `apiKeyEnv` de un agente `openai` no está seteada, lista agentes/tareas faltantes y sale con `1` y una lista de problemas si algo está mal. No ejecuta nada.

Con `--verify` además prueba que cada tarea sea resoluble: copia cada repo a un sandbox descartable, corre `setup`, aplica el `goldenPatch` y exige que todos los checks salgan con `0`. Los repositorios originales nunca se modifican. Esto detecta parches dorados obsoletos y checks que fallan incluso con el arreglo de referencia; es más lento que un validate común porque ejecuta la suite de checks completa por tarea.

---

## Reportes y runs guardados

Por defecto cada run se guarda en `<runsDir>/<runId>/`:

```text
.evalforge/runs/
└── 20261218-012355-c25f/
    ├── run.json        # run completo: manifiesto, cada trial, checks, parches del diff, transcript, tokens, costo
    ├── report.html     # reporte HTML autocontenido (regenerable con `evalforge report`)
    └── checkpoint.json # solo mientras está incompleto: plan, trials completados + diferidos, info de pausa (v0.4+)
```

Los ids de run llevan timestamp UTC y un sufijo aleatorio. Las escrituras son atómicas (archivo temporal + rename). `run.json` no contiene API keys, pero sí incluye transcripts, diffs y salida de checks tal como la reportaron los agentes y comandos, así que tratá los runs guardados como datos potencialmente sensibles. Mientras el run está incompleto solo existe `checkpoint.json`; cuando todos los trials planificados tienen resultado puntuado, el checkpoint se borra y se escriben `run.json` y `report.html`. Ver [Runs largos: tandas, reanudación y cuota](#runs-largos-tandas-reanudación-y-cuota).

Los runs guardados por la v0.3 tienen `schemaVersion: 3` y un `manifest` con tres huellas de reproducibilidad: `suiteFingerprint` (contenido efectivo del repo —cambios trackeados, archivos untracked y fixtures— más revisión base, indicador dirty, tareas resueltas, hash del parche dorado y configuración de la suite), `environmentFingerprint` (SO, arquitectura, release, Node.js, Git, versión de EvalForge y hashes de los lockfiles detectados) y `agentFingerprints` (por agente seleccionado: proveedor, modelo solicitado, parámetros de generación, configuración redactada del adaptador, versión del adaptador, `cliVersion` y metadata del modelo informada por el proveedor). El manifiesto conserva además la configuración efectiva redactada, `configHash`, cada definición de tarea y los detalles saneados de repositorios, entorno y agentes. Los secretos se redactan antes de hashear y guardar. Cambiar sólo el modelo o la configuración del agente cambia la huella del agente pero no la de la suite. Los runs guardados por la v0.2 (`schemaVersion: 2`) conservan sólo `configHash`, configuración y tareas, y los runs v0.1 no tienen manifiesto; ambos se siguen cargando y renderizando sin los campos nuevos.

El reporte HTML es un único archivo estático con CSS inline, un script inline de mejoras y una isla de datos JSON (`<script type="application/json" id="evalforge-run">`) y **sin peticiones, fuentes ni scripts externos**. Trae temas oscuro y claro (sigue `prefers-color-scheme`, con un toggle que recuerda tu elección) y sigue siendo legible con JavaScript deshabilitado. Incluye:

- **Resumen:** pass rate y aprobados/trials, agentes, tareas y trials por tarea, duración y concurrencia, costo (con cobertura `N/M trials with cost`) y tokens de entrada/salida. El encabezado del leaderboard también señala errores de agente o del harness.
- **Dónde se fue el tiempo:** una barra apilada con los totales por fase (sandbox, setup, agent, protect, checks, diff) de todos los trials con timings, visible cuando el run tiene tiempos por fase.
- **Leaderboard:** agentes ordenados por pass rate, con badges de aprobación por tarea, columnas separadas de **Agent time** y **Total time**, tokens de entrada/salida y costo con cobertura. El costo desconocido se muestra `— (0/N)`, un cero real `$0.00 (N/N)`, y un ratio parcial indica que el total cubre sólo los trials que informaron costo.
- **pass@k:** se muestra cuando los agentes corrieron más de un trial por tarea.
- **Cobertura de tareas:** cada tarea con sus tags y qué agentes la resolvieron.
- **Manifiesto del run:** los hashes de configuración, suite y entorno, la revisión/estado dirty/hash de contenido por repositorio, los hashes de lockfiles, las huellas de agentes con la metadata del modelo informada por el proveedor y, por tarea, su prompt, comandos de setup, checks, rutas protegidas y hash del parche dorado (los runs v0.2 muestran sólo el hash de configuración y las definiciones de tarea heredadas).
- **Detalle de trials:** una barra de herramientas fija (búsqueda en tareas, rutas, checks y transcripts; filtros por estado, agente o tarea; expandir/colapsar todo; `/` enfoca la búsqueda) sobre secciones colapsables por agente con cada trial: estado, motivo de falla, chips de tiempos por fase y barra apilada, checks (comando, exit code, duración, salida capturada), estadísticas del diff con parches unificados colapsables por archivo y transcript.
- **Intentos diferidos (v0.4+):** cuando una política de cuota difirió un intento, el reporte muestra un panel separado **Deferred attempts** (con pill `DEFERRED` y el mensaje de cuota que coincidió) y el encabezado indica cuántas veces se reanudó el run. Los intentos diferidos nunca aparecen como `FAIL` ni afectan ninguna métrica.

Los runs guardados antes de la v0.2 no tienen tiempos por fase, manifiesto ni parches del diff; sus reportes se siguen renderizando, con `—` en la columna Agent time, sin barra de tiempos, sin resumen de fases y sin panel de manifiesto. En los runs v0.2 el panel de manifiesto omite las huellas que todavía no existían; `runs --json` devuelve `null` para las huellas faltantes y la tabla de `runs` imprime `-`.

Todo valor dinámico (nombres de agentes, nombres de tareas, diffs, transcripts, errores, salida de checks) se escapa como HTML —incluido el índice de búsqueda de trials— y el JSON embebido escapa `<` (más los separadores de línea U+2028/U+2029), así que no puede cerrar su bloque `<script>`. Los reportes se pueden compartir como archivos o publicar como artefactos estáticos.

La salida de consola usa los mismos datos:

```text
PASS oracle · fix-slugify t2 · 4.1s (agent 1.5s) · +2 -1
FAIL noop · fix-slugify t1 · 3.8s (agent 0ms) · +0 -0
     reason: check "tests" failed

Summary · 3/6 trials passed (50.0%) in 11.9s · cost — (0/6)
Agent   Pass rate  Passed  Avg agent / total  Tokens in / out     Cost  Errors
------  ---------  ------  -----------------  ---------------  -------  ------
oracle     100.0%     3/3     1.5s / 4.2s                -  — (0/3)       0
noop         0.0%     0/3      0ms / 3.7s                -  — (0/3)       0

pass@k
  oracle                 pass@1 100.0% · pass@2 100.0% · pass@3 100.0%
  noop                   pass@1 0.0% · pass@2 0.0% · pass@3 0.0%
```

---

## Runs largos: tandas, reanudación y cuota

Una suite larga (muchas tareas × agentes × trials) no tiene que terminar de una sentada, y un rate-limit del tier gratuito no tiene que contaminar los resultados. Con el `--save` por defecto, cada trial puntuado se persiste en `<runsDir>/<runId>/checkpoint.json`; `run.json` y `report.html` se escriben solo cuando el plan completo está terminado.

```bash
# Correr las primeras 5 tareas con trials pendientes y pausar con exit code 3
evalforge run --limit 5

# Continuar el run incompleto más reciente, de a 5 tareas por vez
evalforge run --resume --limit 5
evalforge run --resume --limit 5

# Terminar lo que falta; esto escribe el único run.json + report.html de todo el run
evalforge run --resume

# Igual, con id explícito; listar runs completados y checkpoints incompletos
evalforge run --resume 20261229-101500-ab12
evalforge runs
```

**Tandas (`--limit N`).** El run conserva su plan original (agentes, tareas y trials por tarea). `--limit N` elige las próximas N tareas de ese plan que todavía tienen trials pendientes y procesa todos sus jobs pendientes. Las tareas ya completadas se saltean; una tarea que quedó a medias por una pausa de cuota cuenta como una de las N y solo corre sus trials pendientes. Si queda trabajo después de la tanda, el run pausa con motivo `limit`.

**Reanudar (`--resume [runId]`).** El run retomado reutiliza el mismo id, `startedAt`, manifiesto y plan, saltea los trials que ya tienen un resultado puntuado y fusiona todo en un único resultado final en el orden original tarea → agente → trial. Sin id, elige el run más reciente que tenga un checkpoint válido. `startedAt` sigue siendo el original; `resumedTimes` cuenta cuántas veces se continuó el run; `durationMs` es el tiempo activo acumulado entre invocaciones (el tiempo en pausa entre invocaciones no se cuenta).

**Chequeos de integridad.** Al retomar, EvalForge reconstruye el manifiesto de la suite y se niega a continuar cuando cambió `suiteFingerprint` (las definiciones de tareas, prompts, checks, parches dorados o el contenido del repositorio son distintos), cuando una tarea o un agente planificado ya no existe en el proyecto, o cuando el archivo de checkpoint está corrupto; un run con `run.json` ya está completo y no se puede retomar. Cambiar solo ajustes del agente como la política `quota` no bloquea el resume. `--resume` no se puede combinar con flags de selección (`-a`, `-t`, `--tag`, `-n`) ni con `--no-save`, porque el plan guardado decide qué se ejecuta; `-j`, `--timeout`, `--keep-sandboxes`, `--limit`, `--report` y `--open` sí están permitidos.

**Pausas.** El run pausa cuando `--limit` deja trabajo pendiente o cuando se dispara una política `quota` (ver [Política de cuota y rate-limit](#política-de-cuota-y-rate-limit-todos-los-adaptadores)). Los trials en vuelo terminan y se guardan antes de la pausa. El `RunResult` devuelto (y la salida `--json`) es el resultado parcial con un objeto `pause`:

```json
{
  "reason": "quota",
  "mode": "stop",
  "agent": "opencode-free",
  "message": "Agent \"opencode-free\" hit a quota/rate limit (matched \"Free usage limit\"). Checkpoint saved; resume with: evalforge run --resume 20261229-101500-ab12",
  "completedTrials": 42,
  "totalTrials": 300,
  "remainingTrials": 258,
  "deferredTrials": 1
}
```

`reason` es `"quota"` o `"limit"`; `waitBudgetExhausted: true` aparece cuando el modo `wait` se rindió tras `maxWaitSec`. Mientras está pausado no se escribe `run.json` ni `report.html` (`--report` se ignora hasta que el run se complete), y la CLI sale con exit code `3`.

**Resistencia a cortes.** Si el proceso se mata o se corta la luz, el último checkpoint queda en disco (a lo sumo hay que repetir un trial si estaba en vuelo). `evalforge runs` lo lista como "in progress when interrupted" y `--resume` continúa desde ahí. El checkpoint se escribe de forma atómica y serializada después de cada trial puntuado; si no se puede escribir, el run falla con un error claro en vez de perder progreso en silencio. No hay lock entre procesos: no reanudes ni ejecutes el mismo run id desde dos procesos a la vez.

**Intentos diferidos.** Los intentos abortados por cuota se guardan en `deferredAttempts` (historial, nunca puntuado) y se reintentan con `--resume` o automáticamente en modo `wait`. Conservan `status: "deferred"`, se imprimen como `DEFERRED` en consola y aparecen en su propio panel **Deferred attempts** del reporte HTML con una opción `Deferred` en el filtro de estado. `runs --json`, `compare`, pass rate, pass@k, costo, tokens y conteo de errores los ignoran.

**Compatibilidad.** Los runs nuevos siguen siendo `schemaVersion: 3`; `deferredAttempts`, `resumedTimes` y `pause` son campos opcionales, así que los runs v1/v2/v3 existentes se siguen cargando, renderizando y comparando igual. Las carpetas sin `run.json` (runs incompletos) las ignoran `listRuns`, `report` y `compare`. `checkpoint.json` solo lo crea la CLI (o la API programática cuando pasa `checkpoint: true`); quienes llaman a `runSuite` directamente sin optar por checkpoints conservan el comportamiento en memoria.

---

## Comparar runs y compuertas de CI

Un solo run responde "qué pasó hoy". Comparar dos runs responde "¿este cambio ayudó?".

```bash
# Corré la suite con el modelo/prompt/config nuevos y compará contra un run conocido como bueno
evalforge run -a mi-agente -n 3
evalforge compare 20261218-031634-bedb latest
```

```text
Compare 20261218-031634-bedb → 20261218-041522-7ac1
Overall  66.7% (2/3) → 75.0% (3/4)  +8.3 pts  ·  duration 5.0s → 4.0s (-1.0s)  ·  cost $0.04 (3/3) → $0.03 (4/4) (-$0.0040)

Agent       Base pass  Candidate pass     Δ pass  Avg agent time  Δ agent time    Δ cost  Cost coverage
-------  ------------  --------------  ---------  --------------  ------------  --------  -------------
agent-a   50.0% (1/2)    100.0% (2/2)  +50.0 pts     1.5s → 1.0s        -500ms  -$0.0050      2/2 → 2/2
agent-b  100.0% (1/1)     50.0% (1/2)  -50.0 pts   500ms → 500ms           0ms  +$0.0010      1/1 → 2/2

Regressions
  agent-b · task-1: 100.0% (1/1) → 0.0% (0/1)
Improvements
  agent-a · task-2: 0.0% (0/1) → 100.0% (1/1)
Added: agent-b · task-2
```

Antes de comparar, EvalForge verifica que ambos runs compartan el mismo `suiteFingerprint` (contenido efectivo del repo, revisión base, estado dirty, tareas resueltas y configuración de la suite). Si las huellas difieren, la comparación se marca `benchmarkChanged: true`, imprime una advertencia **Benchmark changed**, rotula el delta general como no comparable, lista las tareas agregadas/eliminadas/modificadas (con los campos modificados) y restringe la comparación por tarea a las tareas comunes y sin modificar. Los runs guardados antes de la v0.3 no tienen huella: se marcan `suiteCompatibility: "unknown"` con una advertencia de compatibilidad no verificada. La salida JSON agrega `suiteCompatibility`, `benchmarkChanged`, `baseSuiteFingerprint`, `candidateSuiteFingerprint` y `taskChanges`.

Los costos son explícitos en vez de tratar lo desconocido como cero. Los runs, agentes y lados de la comparación exponen `costAvailable`, `costCoverage` (`withCost`/`total`/`rate`), `reportedCost` y `estimatedCost`; `totalCostUsd` es `null` cuando ningún trial tiene costo y, si no, suma sólo los trials con costo. Un cero real se muestra `$0.00 (N/N)`, lo desconocido `— (0/N)`, y una cobertura parcial `$0.03 (2/3)`.

`--json` imprime la comparación completa para dashboards, y `--fail-on-regression` sale con código `1` cuando alguna tarea comparable regresó o (con suite compatible) bajó el pass rate general, así que sirve como compuerta de CI. Si `benchmarkChanged` es `true`, la compuerta se niega a correr y sale con `1` en lugar de declarar regresiones entre suites incompatibles; pasá `--allow-incompatible-suites` para forzar una comparación informativa donde la compuerta sólo evalúa tareas comunes y sin modificar.

Antes de gastar tokens, `evalforge validate --verify` prueba que el benchmark esté sano: copia cada repo a un sandbox, corre `setup`, aplica el parche dorado y exige que pasen todos los checks. Un parche obsoleto o un check que falla con el arreglo de referencia se reporta antes de que corra ningún agente.

Ver [`docs/comparing-runs.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/comparing-runs.md) para las métricas de comparación, el manifiesto del run, el almacenamiento del diff completo y un ejemplo de GitHub Actions.

---

## Modelo de seguridad y aislamiento

EvalForge está diseñado para que ejecutar agentes no confiables contra tareas no confiables no ponga en peligro el repositorio host ni filtre secretos obvios. Es un **sandbox práctico, no una frontera de seguridad endurecida**.

Lo que garantiza:

- **Tu repositorio nunca se modifica.** Los agentes y los checks solo corren en una copia temporal; la copia se elimina después de cada trial.
- **No se copia historial de VCS ni dependencias instaladas.** Se excluyen `.git`, `.evalforge`, `node_modules`, el `tasksDir`/`runsDir` del proyecto y las rutas de `sandbox.exclude`. Un `node_modules` enlazado no es realmente de solo lectura — ver los límites abajo.
- **Los archivos de entorno con secretos quedan afuera.** Se omiten `.env` y todos los `.env.*` (`.env.example`, `.env.sample`, `.env.template` y `.env.dist` se conservan como plantillas). Esto aplica a todos los directorios del repositorio.
- **Las rutas protegidas se aplican del lado del harness.** La restauración de `protect` se ancla al SHA del commit baseline después de que termina el agente, antes de los checks y antes del diff. Un agente malicioso que edita tests, crea archivos nuevos dentro de ellos, los agrega al índice o los commitea igual se califica con los tests originales. Los pathspecs se validan al cargar; un pathspec que no coincide con nada en el baseline se tolera, mientras que una falla real de restauración hace fallar el trial.
- **Las herramientas de la API incorporada no pueden escapar del workspace.** `resolveInside` rechaza rutas absolutas y `..`; las operaciones de escritura y borrado rechazan `.git`, `node_modules` y `.evalforge`; los directorios padre se verifican después de resolver symlinks (incluidos los colgantes), y `write_file` rechaza symlinks como destino de escritura y usa `O_NOFOLLOW` en POSIX.
- **Los reportes son inertes.** Sin recursos externos ni llamadas de red; toda la salida dinámica se escapa, el script inline de mejoras no contiene datos del run y el JSON embebido del run se serializa escapando `<`, U+2028 y U+2029.
- **Los secretos quedan en el entorno.** Las API keys se leen de variables de entorno por petición y nunca se serializan en los runs.
- **Se rechaza el path traversal** en ids de run, pathspecs de `protect` y rutas de reportes.

Lo que **no** garantiza:

- El sandbox es un directorio dentro de la carpeta temporal del sistema, **no un contenedor ni una VM**. Un adaptador `command` o un comando de check corre con los privilegios de tu usuario y puede leer todo lo que tu usuario puede leer (archivos del host, `~/.ssh`, variables de entorno como API keys) o hacer peticiones de red. Usá solo agentes y tareas que confíes, o corré EvalForge dentro de un contenedor/VM con credenciales limitadas para código no confiable.
- Enlazar `node_modules` comparte las dependencias instaladas del repositorio con el sandbox. Un proceso malicioso dentro del sandbox podría modificarlas en disco. Configurá `sandbox.linkNodeModules: false` (e instalá dependencias en `setup` si hace falta) cuando evalúes código no confiable.
- Las herramientas de archivos del adaptador `openai` restringen rutas, pero el **razonamiento del modelo no está confinado** a ellas — no puede ejecutar código por sí mismo, solo llamar a esas cuatro herramientas. Los proveedores que uses reciben tus prompts y contenidos de archivos según sus políticas.
- `protect` cubre solo las rutas que listás. Protegé todo directorio o archivo que influya en la calificación (tests, fixtures, snapshots, scripts de check). Probá el código bajo `protect` vos mismo.
- Los comandos de check y setup corren a través del shell del sistema con sintaxis completa de shell, por diseño.

---

## API programática

Todo lo que hace la CLI se exporta desde el paquete `evalforge-cli` (ESM, con tipos de TypeScript incluidos):

```ts
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
    loadProject,
    renderReport,
    runSuite,
    saveRun,
    summarizeResults,
    writeFileAtomic,
} from "evalforge-cli";

const project = await loadProject("evalforge.config.yaml");

const run = await runSuite({
    project,
    agentNames: ["oracle", "mi-agente"],
    tags: ["bugfix"],
    trials: 3,
    concurrency: 4,
    version: "0.4.0",
    // Optar por runs reanudables: checkpoint después de cada trial y pausa tras 5 tareas como máximo.
    // Después se continúa con `resumeRunId: run.id` (o cualquier id que devuelva listResumableRuns).
    checkpoint: true,
    limitTasks: 5,
    onProgress(event) {
        if (event.type === "trial:done") {
            const { agent, taskId, trial, passed, durationMs } = event.trial;
            console.log(`${passed ? "PASS" : "FAIL"} ${agent} ${taskId} t${trial} (${durationMs} ms)`);
        }
    },
});

if (run.pause) {
    console.log(`Pausado (${run.pause.reason}): quedan ${run.pause.remainingTrials} trials en ${run.id}`);
} else {
    const dir = await saveRun(project.runsDir, run);
    await writeFileAtomic(path.join(dir, "report.html"), renderReport(run));
    console.log(run.summary.agents.map((a) => `${a.agent}: ${a.passRate} (${a.passAtK})`));
}

// Helpers puros
const summary = summarizeResults(run.results, run.durationMs);
await writeFile("summary.json", JSON.stringify(summary, null, 2));
```

Exportaciones principales:

| Export | Propósito |
| --- | --- |
| `loadProject`, `findConfigFile`, `CONFIG_FILE_NAMES` | Cargar y validar un proyecto. |
| `runSuite` | Ejecutar un run del benchmark y devolver un `RunResult`; soporta filtros, callbacks de progreso y hooks por trial. Las opciones `checkpoint`, `resumeRunId` y `limitTasks` habilitan tandas reanudables y pausas por cuota; `onProgress` emite `trial:deferred`, `quota:wait`, `quota:retry` y `run:paused`. |
| `isDeferredTrial` | Verdadero cuando una política de cuota difirió el resultado de un trial y no debe puntuarse. |
| `findQuotaMatch`, `compileQuotaPattern`, `quotaOutputText`, `runQuotaProbe` | Helpers de detección de cuota/rate-limit (comparar contra un `AgentOutcome`, compilar la regex de una política, correr un comando probe). |
| `summarizeResults`, `passAtK`, `computePassAtK` | Métricas y el estimador insesgado de pass@k. |
| `summarizeCost`, `trialCost` | Modelo explícito de costos: costo informado vs estimado, disponibilidad y cobertura, sin tratar lo desconocido como cero. |
| `createSandbox`, `restoreBaselinePaths`, `getDiffStats`, `commitBaseline` | Primitivas del ciclo de vida del sandbox. |
| `verifyTasks` | Verificar cada tarea en un sandbox: setup, parche dorado y checks. |
| `compareRuns`, `formatComparison` | Comparar dos `RunResult` y renderizar la comparación. |
| `buildRunManifest`, `applyReportedAgentMetadata` | Construir el manifiesto redactado y con huellas del run y fusionar la metadata del modelo informada por el proveedor. |
| `saveRun`, `loadRun`, `listRuns`, `getLatestRun`, `runDir`, `writeFileAtomic`, `isSafeRunId` | Almacenamiento de runs. |
| `checkpointPath`, `writeCheckpoint`, `loadCheckpoint`, `deleteCheckpoint`, `listResumableRuns`, `getLatestResumableRun` | Checkpoints incrementales para runs reanudables. |
| `renderReport` | Construir el reporte HTML autocontenido. |
| `formatTrialLines`, `buildConsoleLeaderboard`, `formatRunSummary`, `trialFailureReason`, `renderTable`, `formatCostValue`, `formatCostCoverage` | Renderizado de consola. |
| `createAdapter`, `executeTool`, `resolveInside`, `FILE_TOOL_DEFINITIONS`, `TOOL_NAMES` | Fábrica de adaptadores y herramientas de archivos incorporadas. |
| `configSchema`, `taskSchema`, `openaiAgentSchema`, `commandAgentSchema`, `quotaPolicySchema`, `quotaProbeSchema`, `DEFAULT_QUOTA_PATTERN`, … | Esquemas Zod para configuración y tareas. |
| `buildProgram`, `main`, `getVersion`, `scaffoldProject`, `sampleProjectFiles` | CLI y scaffolding. |

Tipos: `RunResult`, `RunManifest`, `RunManifestTask`, `RunManifestRepo`, `RunManifestEnvironment`, `RunManifestLockfile`, `RunManifestAgentInfo`, `TrialResult`, `TrialTimings`, `TrialPhase`, `RunSummary`, `AgentSummary`, `CostSummary`, `CostCoverage`, `CostSource`, `RunComparison`, `CompareMetrics`, `AgentSideMetrics`, `SuiteCompatibility`, `TaskDefinitionChange`, `RunCheckpoint`, `RunPlan`, `RunPauseInfo`, `RunPauseReason`, `ResumableRunInfo`, `QuotaPolicyConfig`, `QuotaProbeConfig`, `QuotaMatch`, `QuotaProbeResult`, `AgentAdapter`, `AgentOutcome`, `AgentRunContext`, `LoadedProject`, `LoadedTask`, `DiffStats`, … Ver `dist/index.d.ts` para la superficie completa.

---

## Desarrollo

```bash
npm install
npm run dev -- --help      # ejecutar la CLI desde fuentes TypeScript (tsx)
npm run build              # compilar src/ a dist/ (tsc)
npm run typecheck          # tsc --noEmit para src/ y para tests/
npm test                   # suite de Vitest (unitarios + end-to-end + CLI)
npm run test:coverage      # la misma suite con cobertura V8 y umbrales obligatorios
npm run lint               # oxlint (los warnings son errores)
npm run bench              # benchmark sintético de sandbox/restore/diff (docs/performance.md)
npm run smoke:pack         # empaquetar, inspeccionar e instalar el tarball en un proyecto limpio
npm pack --dry-run         # inspeccionar el contenido del tarball publicado
```

`npm pack` / `npm publish` recompilan `dist/` primero (`prepack`), y `npm publish` corre la compuerta completa (`prepublishOnly`: lint, typecheck, la suite con cobertura y umbrales obligatorios, build y `smoke:pack`). `npm run smoke:pack` empaqueta el tarball en un directorio temporal, verifica que sólo incluya archivos de runtime (nada de `src/`, tests, scripts ni el roadmap interno), lo instala en un proyecto consumidor limpio y ejercita `--version`, `init`, `validate --verify`, `run`, `runs`, `compare`, `report` y la API programática. CI corre el mismo script en Linux y Windows, además de lint, typecheck, tests, umbrales de cobertura, CodeQL y actualizaciones semanales de Dependabot.

Estructura del proyecto:

```text
src/
  cli.ts              CLI de Commander (init, validate, run, runs, compare, report)
  scaffold.ts         Plantillas para `evalforge init`
  config/             Esquemas Zod (schema.ts) y carga de proyecto/tareas (load.ts)
  adapters/           Contrato de adaptador, oracle/noop, command, compatible con OpenAI, herramientas de archivos
  core/               Sandbox + baseline git, pool del runner, checks, verify, compare, manifest, stats, storage, tipos
  report/             Reporte HTML autocontenido, comparación y consola, progreso en vivo
  utils/              Ejecución de procesos, formato, logging, errores
scripts/bench.ts      Benchmark sintético de sandbox/restore/diff detrás de `npm run bench`
scripts/smoke-pack.ts Smoke test del tarball detrás de `npm run smoke:pack` y `npm publish`
tests/                Suites de Vitest: unitarios, adaptadores (servidor HTTP mock), sandbox, progreso, verify, compare, e2e, CLI
docs/                 Guías: escritura de tareas, adaptadores, modelo de seguridad, performance, comparación de runs
examples/real-world/  Benchmark de tres tareas sobre dos repositorios públicos
.github/workflows/    Matriz de CI + smoke test del tarball, CodeQL, publish a npm (provenance)
tsconfig.test.json    Verifica los tipos de la suite de tests (lo usa `npm run typecheck`)
```

La suite de tests cubre las herramientas de archivos y los escapes de rutas (incluidos escapes por symlinks), los contratos de adaptadores contra un servidor local simulado (mock) de chat completions (loop de herramientas, uso/costo, errores, timeouts, `maxSteps`, metadata del modelo informada), la validación de configuración y tareas, pass@k, el modelo explícito de costos (costos informados, estimados, cero real y ausentes con cobertura), la seguridad del storage, el escapado del reporte y la integridad de la isla de datos, la restauración anti-cheat de `protect` (incluida la restauración por lotes), los tiempos por fase, el orden diff-antes-que-checks, el renderizado de progreso en vivo, `--quiet`, los runs viejos sin timings, la verificación de tareas, la comparación compatible de suites (suites iguales, tareas agregadas/eliminadas/modificadas, suites incompatibles y el flag de override de la compuerta), el manifiesto del run y las huellas de reproducibilidad (working trees sucios, archivos untracked, parches dorados, lockfiles, cambios de agente y redacción de secretos), y el flujo completo de la CLI (`init → validate → run → runs → compare → report`).

Ver [`docs/`](https://github.com/Bytech-Technology/evalforge/tree/main/docs) para guías más profundas (en inglés):

- [`docs/writing-tasks.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/writing-tasks.md) — escribir tareas decisivas y justas.
- [`docs/adapters.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/adapters.md) — conectar agentes CLI y proveedores compatibles con OpenAI.
- [`docs/security.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/security.md) — detalles de aislamiento, modelo de amenazas y límites.
- [`docs/performance.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/performance.md) — costos medidos de sandbox/restore/diff y cómo reproducirlos.
- [`docs/comparing-runs.md`](https://github.com/Bytech-Technology/evalforge/blob/main/docs/comparing-runs.md) — comparación de runs, verificación de tareas, manifiesto del run y compuertas de CI.

---

## Limitaciones y hoja de ruta

Alcance actual (v0.4):

- Adaptadores: `oracle`, `noop`, `command`, `openai`. Los adaptadores personalizados son posibles a través de la API programática (`AgentAdapter`), pero todavía no se cargan automáticamente desde la configuración.
- El adaptador `openai` es un loop mínimo de agente con herramientas de archivos (cuatro herramientas, sin shell), no un agente de programación completo con terminal; para agentes con terminal usá `command`.
- El costo solo se calcula cuando `pricing` está configurado (marcado como estimado); los conteos de tokens vienen del campo `usage` del proveedor. Los adaptadores que no informan costo (como `command`) muestran costo desconocido con cobertura `0/N` en vez de `$0`.
- La creación del sandbox copia el árbol del repositorio; los repositorios muy grandes pagan ese costo en cada trial. `sandbox.exclude` y `linkNodeModules` lo mantienen manejable.
- Los parches del diff se truncan a 24 KiB / 400 líneas por archivo para que los reportes se puedan compartir; los archivos binarios conservan solo las estadísticas.
- `compare` trabaja con runs guardados en `runsDir`; no descarga baselines remotos.
- Los runs reanudables no tienen lock entre procesos: no se soporta reanudar el mismo run id desde dos procesos a la vez. Un run pausado no es un run guardado hasta que se completa (`runs --json`, `report` y `compare` solo ven runs completados); `--json` y la API programática exponen el estado parcial.
- Sin dashboard web, sin base de datos, sin ejecución remota: los runs son archivos JSON y documentos HTML en disco.

Próximos pasos naturales: más adaptadores de primera clase (Anthropic Messages, OpenAI Responses, servidores de herramientas MCP), sandboxing con contenedores y snapshots de baseline para CI.

---

## Licencia

[MIT](https://github.com/Bytech-Technology/evalforge/blob/main/LICENSE). Las contribuciones y los packs de tareas son bienvenidos. Ver [CONTRIBUTING.md](https://github.com/Bytech-Technology/evalforge/blob/main/CONTRIBUTING.md) y [SECURITY.md](https://github.com/Bytech-Technology/evalforge/blob/main/SECURITY.md).
