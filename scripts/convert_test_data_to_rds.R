args <- commandArgs(trailingOnly = FALSE)
script_arg <- grep("^--file=", args, value = TRUE)
if (length(script_arg) != 1L) {
  stop("Run this script with Rscript so the repository root can be located.")
}

script_path <- normalizePath(sub("^--file=", "", script_arg[[1L]]), winslash = "/", mustWork = TRUE)
repo_root <- normalizePath(file.path(dirname(script_path), ".."), winslash = "/", mustWork = TRUE)
fixture_root <- file.path(repo_root, "test", "fixtures")
output_root <- file.path(fixture_root, "rds")
dir.create(output_root, recursive = TRUE, showWarnings = FALSE)

required_packages <- c("haven", "jsonlite")
missing_packages <- required_packages[!vapply(required_packages, requireNamespace, logical(1), quietly = TRUE)]
if (length(missing_packages)) {
  stop("Missing R packages required only to regenerate fixtures: ", paste(missing_packages, collapse = ", "))
}

read_sas <- function(relative_path) {
  path <- file.path(repo_root, relative_path)
  data <- haven::read_sas(path)
  data <- haven::zap_labels(data)
  data <- haven::zap_formats(data)
  data
}

read_xpt <- function(relative_path) {
  path <- file.path(repo_root, relative_path)
  data <- haven::read_xpt(path)
  data <- haven::zap_labels(data)
  data <- haven::zap_formats(data)
  data
}

read_dataset_json <- function(relative_path) {
  path <- file.path(repo_root, relative_path)
  document <- jsonlite::fromJSON(path, simplifyVector = TRUE)
  rows <- document$rows
  if (is.null(rows)) {
    rows <- matrix(nrow = 0L, ncol = length(document$columns))
  }
  data <- as.data.frame(rows, stringsAsFactors = FALSE, optional = TRUE)
  column_names <- document$columns$name
  names(data) <- column_names

  for (index in seq_len(nrow(document$columns))) {
    column <- document$columns[index, , drop = FALSE]
    values <- data[[index]]
    type <- tolower(column$dataType)
    if (type == "integer") {
      data[[index]] <- as.integer(values)
    } else if (type %in% c("float", "double")) {
      data[[index]] <- as.numeric(values)
    } else if (type == "boolean") {
      data[[index]] <- ifelse(is.na(values), NA, tolower(values) == "true")
    }
    if (!is.na(column$label[[1L]])) {
      attr(data[[index]], "label") <- column$label[[1L]]
    }
  }
  attr(data, "label") <- document$label
  data
}

fixtures <- list(
  "dm-from-sas7bdat.rds" = read_sas("test/sasdata/sdtm/dm.sas7bdat"),
  "dm-from-xpt.rds" = read_xpt("test/xpt/sdtm/dm.xpt"),
  "dm-from-dataset-json.rds" = read_dataset_json("test/datasetjson/sdtm/dm.json")
)

for (name in names(fixtures)) {
  output <- file.path(output_root, name)
  saveRDS(fixtures[[name]], output, version = 3)
  cat(sprintf("%s\t%d rows\t%d columns\t%d bytes\n",
              output, nrow(fixtures[[name]]), ncol(fixtures[[name]]),
              file.info(output)$size))
}
