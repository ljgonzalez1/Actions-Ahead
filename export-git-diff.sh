#!/usr/bin/env bash
# Exporta commits exclusivos y diferencias de contenido entre dos referencias Git.
set -euo pipefail

usage() {
  cat <<'HELP'
Uso:
  export-git-diff.sh <ref-origen> <ref-destino> [reporte.md|reporte.txt]

Ejemplos:
  ./export-git-diff.sh v0.7.0 v0.8.0 comparacion.md
  ./export-git-diff.sh main origin/develop comparacion.txt
  ./export-git-diff.sh v0.7.0 HEAD

Por defecto, escribe git-diff-report.md en el directorio actual.
El reporte compara los commits finales de ambas referencias; no incluye
modificaciones sin commit del árbol de trabajo.
HELP
}

if (( $# < 2 || $# > 3 )); then
  usage >&2
  exit 2
fi

ref_from=$1
ref_to=$2
output=${3:-git-diff-report.md}

case "$output" in
  *.md|*.markdown) format=md ;;
  *.txt)         format=txt ;;
  *) printf 'Error: el archivo de salida debe terminar en .md, .markdown o .txt\n' >&2; exit 2 ;;
esac

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1 &&
   ! git rev-parse --is-bare-repository >/dev/null 2>&1; then
  printf 'Error: ejecuta este script dentro de un repositorio Git.\n' >&2
  exit 1
fi

# Resolver a hashes evita confundir revisiones con opciones/comandos y fija
# los extremos incluso si las referencias se actualizan durante el proceso.
if ! sha_from=$(git rev-parse --verify --quiet --end-of-options "${ref_from}^{commit}"); then
  printf "Error: la referencia de origen '%s' no existe o no apunta a un commit.\n" "$ref_from" >&2
  printf 'Comprueba git branch -a y git tag -l; si corresponde, usa git fetch --all --tags.\n' >&2
  exit 1
fi
if ! sha_to=$(git rev-parse --verify --quiet --end-of-options "${ref_to}^{commit}"); then
  printf "Error: la referencia de destino '%s' no existe o no apunta a un commit.\n" "$ref_to" >&2
  printf 'Comprueba git branch -a y git tag -l; si corresponde, usa git fetch --all --tags.\n' >&2
  exit 1
fi

output_dir=$(dirname -- "$output")
if [[ ! -d "$output_dir" ]]; then
  printf "Error: el directorio de salida no existe: %s\n" "$output_dir" >&2
  exit 1
fi

tmp=$(mktemp "${TMPDIR:-/tmp}/export-git-diff.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT

if [[ "$format" == md ]]; then
  printf '# Comparación de Git\n\n' >> "$tmp"
  printf '**Origen:** `%s`  \n**Destino:** `%s`\n\n' "$ref_from" "$ref_to" >> "$tmp"
  printf '**Commit origen:** `%s`  \n**Commit destino:** `%s`\n\n' "$sha_from" "$sha_to" >> "$tmp"
  printf '## Commits exclusivos\n\n' >> "$tmp"
else
  printf 'Comparación Git: %s -> %s\n' "$ref_from" "$ref_to" >> "$tmp"
  printf 'Commit origen:  %s\nCommit destino: %s\n\n' "$sha_from" "$sha_to" >> "$tmp"
  printf '%s\nCOMMITS EXCLUSIVOS\n\n' '================================================================' >> "$tmp"
fi

# En A...B, '<' representa commits exclusivos de A y '>' los de B.
read -r count_from count_to < <(git rev-list --left-right --count "${sha_from}...${sha_to}")
if [[ "$format" == md ]]; then
  printf -- '- `<`: solo en `%s` (%s)\n' "$ref_from" "$count_from" >> "$tmp"
  printf -- '- `>`: solo en `%s` (%s)\n\n' "$ref_to" "$count_to" >> "$tmp"
  printf '```text\n' >> "$tmp"
else
  printf '< = solo en %s (%s)\n' "$ref_from" "$count_from" >> "$tmp"
  printf '> = solo en %s (%s)\n\n' "$ref_to" "$count_to" >> "$tmp"
fi

if (( count_from + count_to == 0 )); then
  printf '(Sin commits exclusivos)\n' >> "$tmp"
else
  git --no-pager log --no-color --left-right \
    --date=short --format='%m %h | %ad | %an | %s' \
    "${sha_from}...${sha_to}" >> "$tmp"
  printf '\n' >> "$tmp"
fi

if [[ "$format" == md ]]; then
  printf '```\n\n## Resumen de cambios\n\n```text\n' >> "$tmp"
else
  printf '\n%s\nRESUMEN DE CAMBIOS\n\n' '================================================================' >> "$tmp"
fi

# Mismo criterio de renombres/formatos que el parche de abajo.
if git diff --quiet --no-relative --no-ext-diff "$sha_from" "$sha_to" --; then
  printf '(Sin diferencias de contenido entre las referencias)\n' >> "$tmp"
else
  git --no-pager diff --no-color --no-ext-diff --no-textconv \
    --no-relative --find-renames --stat "$sha_from" "$sha_to" -- >> "$tmp"
fi

if [[ "$format" == md ]]; then
  printf '```\n\n## Archivos modificados y parches completos\n\n' >> "$tmp"
else
  printf '\n%s\nARCHIVOS MODIFICADOS Y PARCHES COMPLETOS\n\n' '================================================================' >> "$tmp"
fi

# La separación se hace a partir del encabezado real de cada bloque de Git.
# Así, las detecciones de renombres, los permisos y los parches binarios
# permanecen exactamente como los emite una única ejecución de git diff.
git --no-pager diff --no-color --no-ext-diff --no-textconv \
  --no-relative --find-renames --binary --full-index \
  "$sha_from" "$sha_to" -- |
awk -v format="$format" '
  function finish_file() {
    if (format == "md") print "~~~~~~~~"
    else print ""
  }
  function start_file(line,    label, sep, lhs, rhs) {
    if (files > 0) {
      finish_file()
      print ""
    }
    files++

    # El propio encabezado diff --git conserva ambas rutas sin alterar;
    # esta etiqueta adicional es solo para facilitar la lectura.
    label = line
    sub(/^diff --git /, "", label)
    sep = index(label, " b/")
    if (sep > 0 && substr(label, 1, 2) == "a/") {
      lhs = substr(label, 3, sep - 3)
      rhs = substr(label, sep + 3)
      if (lhs == rhs) label = lhs
      else label = lhs " -> " rhs
    }

    if (format == "md") {
      printf "### Archivo %d: %s\n\n~~~~~~~~diff\n", files, label
    } else {
      print "----------------------------------------------------------------"
      printf "Archivo %d: %s\n\n", files, label
    }
  }
  /^diff --git / { start_file($0) }
  { print }
  END {
    if (files > 0) finish_file()
    else print "(Sin archivos con diferencias entre las referencias)"
  }
' >> "$tmp"

# Se usa archivo temporal para evitar informes parciales si Git o awk fallan.
mv -f -- "$tmp" "$output"
printf 'Reporte generado: %s\n' "$output"
