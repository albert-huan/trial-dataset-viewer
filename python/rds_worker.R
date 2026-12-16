json_string <- function(value) {
  if (is.na(value)) return("null")
  codepoints <- utf8ToInt(enc2utf8(as.character(value)))
  escaped <- vapply(codepoints, function(codepoint) {
    if (codepoint == 34L) return('\\"')
    if (codepoint == 92L) return('\\\\')
    if (codepoint == 8L) return('\\b')
    if (codepoint == 9L) return('\\t')
    if (codepoint == 10L) return('\\n')
    if (codepoint == 12L) return('\\f')
    if (codepoint == 13L) return('\\r')
    if (codepoint < 32L || codepoint > 126L) {
      if (codepoint <= 65535L) return(sprintf("\\u%04x", codepoint))
      adjusted <- codepoint - 65536L
      high <- 55296L + adjusted %/% 1024L
      low <- 56320L + adjusted %% 1024L
      return(sprintf("\\u%04x\\u%04x", high, low))
    }
    intToUtf8(codepoint)
  }, character(1))
  paste0('"', paste0(escaped, collapse = ""), '"')
}

json_number <- function(value) {
  if (is.na(value) || !is.finite(value)) return("null")
  format(value, digits = 17, scientific = TRUE, trim = TRUE)
}

json_strings <- function(values) {
  values <- enc2utf8(as.character(values))
  # Keep the wire ASCII-only (including on Windows). Escape printable ASCII
  # by vector, and preserve the existing Unicode/control-character path.
  plain <- grepl("^[ -~]*$", values, useBytes = TRUE) & !grepl("[\r\n]", values, useBytes = TRUE)
  result <- character(length(values))
  escaped <- gsub('\\', '\\\\', values[plain], fixed = TRUE)
  escaped <- gsub('"', '\\"', escaped, fixed = TRUE)
  if (any(plain)) result[plain] <- paste0('"', escaped, '"')
  result[!plain] <- vapply(values[!plain], json_string, character(1))
  result
}

json_values <- function(column, indices, kind) {
  values <- column[indices]
  missing <- is.na(values)
  result <- rep("null", length(values))
  valid <- !missing

  if (kind == "number") {
    valid <- valid & is.finite(values)
    if (any(valid)) {
      formatted <- format(values[valid], digits = 17, scientific = TRUE, trim = TRUE)
      # Vector formatting pads coefficients to a common width. Remove only
      # insignificant trailing zeros so output matches scalar format().
      formatted <- sub("\\.e", "e", sub(
        "(?<=\\d)0+(?=e[+-]?[0-9]+$)", "", formatted, perl = TRUE
      ))
      result[valid] <- formatted
    }
  } else if (kind == "integer") {
    result[valid] <- as.character(values[valid])
  } else if (kind == "logical") {
    result[valid] <- json_strings(values[valid])
  } else {
    if (kind == "factor") {
      values <- as.character(values)
    } else if (kind == "date") {
      values <- format(values, "%Y-%m-%d")
    } else if (kind == "datetime") {
      values <- format(values, "%Y-%m-%dT%H:%M:%OS6Z", tz = "UTC", usetz = FALSE)
    }
    result[valid] <- json_strings(values[valid])
  }
  result
}

fail <- function(message) {
  cat(paste0("RDS preview: ", conditionMessage(message), "\n"), file = stderr())
  quit(save = "no", status = 1L)
}

main <- function() {
  args <- commandArgs(trailingOnly = TRUE)
  if (length(args) != 1L) stop("Expected exactly one RDS file path.")

  object <- tryCatch(readRDS(args[[1L]]), error = fail)
  if (!is.data.frame(object)) stop("RDS object is not a data.frame or tibble.")
  if (anyDuplicated(names(object))) stop("RDS data frame has duplicate column names.")
  if (any(!nzchar(names(object)))) stop("RDS data frame contains an unnamed column.")
  reserved <- c("__rowNum__", "__sas_row_id__", "__trial_dataset_workbench_row_id__")
  if (any(tolower(names(object)) %in% tolower(reserved))) {
    stop("RDS data frame contains a column name reserved by the viewer.")
  }

  kinds <- character(ncol(object))
  semantic <- character(ncol(object))
  for (index in seq_along(object)) {
    column <- object[[index]]
    cls <- class(column)
    if (is.factor(column)) {
      kinds[[index]] <- "factor"
      semantic[[index]] <- "string"
    } else if (inherits(column, "POSIXct") && is.atomic(column)) {
      kinds[[index]] <- "datetime"
      semantic[[index]] <- "datetime"
    } else if (inherits(column, "Date") && is.atomic(column)) {
      kinds[[index]] <- "date"
      semantic[[index]] <- "date"
    } else if (is.logical(column) && is.null(attr(column, "class"))) {
      kinds[[index]] <- "logical"
      semantic[[index]] <- "string"
    } else if (is.integer(column) && is.null(attr(column, "class"))) {
      kinds[[index]] <- "integer"
      semantic[[index]] <- "number"
    } else if (is.numeric(column) && is.null(attr(column, "class"))) {
      kinds[[index]] <- "number"
      semantic[[index]] <- "number"
    } else if (is.character(column) && is.null(attr(column, "class"))) {
      kinds[[index]] <- "character"
      semantic[[index]] <- "string"
    } else {
      stop(sprintf("Unsupported RDS column '%s' with class: %s.",
                   names(object)[[index]], paste(cls, collapse = "/")))
    }
  }

  labels <- vapply(seq_along(object), function(index) {
    label <- attr(object[[index]], "label")
    if (is.null(label) || length(label) != 1L || is.na(label)) "" else as.character(label)
  }, character(1))
  dataset_label <- attr(object, "label")
  if (is.null(dataset_label) || length(dataset_label) != 1L || is.na(dataset_label)) {
    dataset_label <- ""
  }
  file_size <- file.info(args[[1L]])$size
  file_size_json <- if (is.na(file_size)) "null" else sprintf("%.0f", file_size)
  variables <- lapply(seq_along(object), function(index) {
    list(
      index = index - 1L,
      name = names(object)[[index]],
      label = labels[[index]],
      type = semantic[[index]],
      rawType = if (semantic[[index]] == "number") "numeric" else "character",
      sasFormat = "",
      storageWidth = if (kinds[[index]] %in% c("integer", "number", "logical")) 0L else
        max(1L, max(nchar(as.character(object[[index]]), type = "bytes"), 0L, na.rm = TRUE))
    )
  })
  variables_json <- if (length(variables)) {
    paste0("[", paste(vapply(variables, function(variable) {
      paste0('{"index":', variable$index,
             ',"name":', json_string(variable$name),
             ',"label":', json_string(variable$label),
             ',"type":', json_string(variable$type),
             ',"rawType":', json_string(variable$rawType),
             ',"sasFormat":"","storageWidth":', variable$storageWidth, "}")
    }, character(1)), collapse = ","), "]")
  } else "[]"
  metadata <- paste0(
    '{"kind":"metadata","metadata":{"browseOnly":true,',
    '"filePath":', json_string(normalizePath(args[[1L]], winslash = "/", mustWork = TRUE)), ",",
    '"fileName":', json_string(basename(args[[1L]])), ',"fileType":"rds",',
    '"datasetName":', json_string(tools::file_path_sans_ext(basename(args[[1L]]))), ",",
    '"datasetLabel":', json_string(dataset_label),
    ',"rowCount":', nrow(object), ',"columnCount":', ncol(object),
    ',"encoding":"UTF-8","compression":"RDS","fileSizeBytes":',
    file_size_json,
    ',"engineName":"RDS (R ', getRversion(), ' + DuckDB)","variables":', variables_json,
    ',"missingValueDisplay":"NA"}}'
  )
  cat(metadata, "\n", sep = "")
  batch_size <- 500L
  if (nrow(object) > 0L) {
    for (start in seq.int(1L, nrow(object), by = batch_size)) {
      indices <- seq.int(start, min(nrow(object), start + batch_size - 1L))
      encoded_columns <- lapply(seq_along(object), function(column) {
        json_values(object[[column]], indices, kinds[[column]])
      })
      encoded <- if (length(encoded_columns)) {
        matrix(unlist(encoded_columns, use.names = FALSE),
               nrow = length(indices), ncol = length(encoded_columns))
      } else {
        matrix(character(), nrow = length(indices), ncol = 0L)
      }
      for (row in seq_along(indices)) {
        values <- encoded[row, , drop = TRUE]
        cat('{"kind":"row","values":[', paste(values, collapse = ","), "]}\n", sep = "")
      }
    }
  }
}

tryCatch(main(), error = fail)
