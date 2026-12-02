#include <emscripten.h>
#include <stdint.h>
#include <limits.h>
#include <math.h>
#include "readstat.h"

// Positions are checked before crossing into JS; double represents every
// integer through 2^53-1 exactly. Never narrow a file position to wasm32.
_Static_assert(sizeof(readstat_off_t) >= 8, "64-bit file offsets required");
#define MAX_POSITION INT64_C(9007199254740991)

EM_JS(double, host_size, (void), { return Module['source'].size; });
EM_JS(int, host_read, (void *dst, double pos, unsigned int length), {
    return Module['source'].read(HEAPU8, dst >>> 0, pos, length);
});
EM_JS(void, emit_metadata, (double rows, int cols, const char *name,
        const char *label, const char *encoding, int compression), {
    Module['sink'].metadata(rows, cols, name ? UTF8ToString(name) : "",
        label ? UTF8ToString(label) : "", encoding ? UTF8ToString(encoding) : "", compression);
});
EM_JS(int, emit_column, (int index, const char *name, const char *label,
        const char *format, int text, unsigned int width), {
    return Module['sink'].column(index, UTF8ToString(name), label ? UTF8ToString(label) : "",
        format ? UTF8ToString(format) : "", !!text, width);
});
EM_JS(int, emit_value, (int row, int col, int kind, double number, const char *text, int tag), {
    return Module['sink'].value(row, col, kind === 1 ? (text ? UTF8ToString(text) : "") :
        kind === 2 ? number : null, tag);
});
EM_JS(void, emit_error, (const char *message), { Module['sink'].error(UTF8ToString(message)); });

typedef struct { readstat_off_t pos, size; } input_t;

static int open_input(const char *path, void *ctx) {
    (void)path;
    double size = host_size();
    if (!isfinite(size) || size < 0 || size > MAX_POSITION || floor(size) != size) return -1;
    *(input_t *)ctx = (input_t){0, (readstat_off_t)size};
    return 0;
}

static int close_input(void *ctx) { (void)ctx; return 0; }

static readstat_off_t seek_input(readstat_off_t offset, readstat_io_flags_t whence, void *ctx) {
    input_t *in = ctx;
    readstat_off_t base;
    switch (whence) {
    case READSTAT_SEEK_SET: base = 0; break;
    case READSTAT_SEEK_CUR: base = in->pos; break;
    case READSTAT_SEEK_END: base = in->size; break;
    default: return -1;
    }
    if (offset < -base || offset > MAX_POSITION - base) return -1;
    return in->pos = base + offset;
}

static ssize_t read_input(void *buffer, size_t bytes, void *ctx) {
    input_t *in = ctx;
    if (in->pos >= in->size) return 0;
    if (bytes > INT_MAX) return -1;
    if ((uint64_t)bytes > (uint64_t)(in->size - in->pos)) bytes = in->size - in->pos;
    size_t done = 0;
    while (done < bytes) {
        unsigned int n = bytes - done > 65536 ? 65536 : bytes - done;
        int got = host_read((unsigned char *)buffer + done, (double)in->pos, n);
        if (got < 0 || (unsigned int)got > n) return -1;
        if (!got) break;
        done += got;
        in->pos += got;
    }
    return (ssize_t)done;
}

static readstat_error_t update_input(long size, readstat_progress_handler progress, void *user, void *io) {
    (void)size; (void)progress; (void)user; (void)io;
    return READSTAT_OK;
}

static int metadata_handler(readstat_metadata_t *m, void *ctx) {
    (void)ctx;
    emit_metadata((double)m->row_count, readstat_get_var_count(m), readstat_get_table_name(m),
        readstat_get_file_label(m), readstat_get_file_encoding(m), readstat_get_compression(m));
    return READSTAT_HANDLER_OK;
}

static int variable_handler(int index, readstat_variable_t *v, const char *labels, void *ctx) {
    (void)labels; (void)ctx;
    return emit_column(index, readstat_variable_get_name(v), readstat_variable_get_label(v),
        readstat_variable_get_format(v), readstat_variable_get_type_class(v) == READSTAT_TYPE_CLASS_STRING,
        readstat_variable_get_storage_width(v)) ? READSTAT_HANDLER_OK : READSTAT_HANDLER_SKIP_VARIABLE;
}

static int value_handler(int row, readstat_variable_t *v, readstat_value_t value, void *ctx) {
    (void)ctx;
    int col = readstat_variable_get_index(v);
    if (readstat_value_is_missing(value, v))
        return emit_value(row, col, 0, 0, NULL, readstat_value_is_tagged_missing(value) ?
            (unsigned char)readstat_value_tag(value) : 0);
    if (readstat_value_type_class(value) == READSTAT_TYPE_CLASS_STRING)
        return emit_value(row, col, 1, 0, readstat_string_value(value), 0);
    return emit_value(row, col, 2, readstat_double_value(value), NULL, 0);
}

static void error_handler(const char *message, void *ctx) { (void)ctx; emit_error(message); }

EMSCRIPTEN_KEEPALIVE
int parse_dataset(int xpt, int mode, int offset, int limit, const char *encoding) {
    input_t input = {0};
    readstat_parser_t *parser = readstat_parser_init();
    if (!parser) return READSTAT_ERROR_MALLOC;
    readstat_set_io_ctx(parser, &input);
    readstat_set_open_handler(parser, open_input);
    readstat_set_close_handler(parser, close_input);
    readstat_set_read_handler(parser, read_input);
    readstat_set_seek_handler(parser, seek_input);
    readstat_set_update_handler(parser, update_input);
    readstat_set_metadata_handler(parser, metadata_handler);
    readstat_set_variable_handler(parser, variable_handler);
    readstat_set_error_handler(parser, error_handler);
    if (mode != 0) readstat_set_value_handler(parser, value_handler);
    readstat_set_row_limit(parser, limit);
    readstat_set_row_offset(parser, offset);
    if (encoding && *encoding) readstat_set_file_character_encoding(parser, encoding);
    readstat_error_t result = xpt ? readstat_parse_xport(parser, "", NULL) :
        readstat_parse_sas7bdat(parser, "", NULL);
    if (result != READSTAT_OK) emit_error(readstat_error_message(result));
    readstat_parser_free(parser);
    return result;
}
