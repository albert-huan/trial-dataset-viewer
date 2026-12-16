"""Measure the Python worker on a deterministic million-row XPORT v8 file."""
import argparse
import ctypes
import json
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter
import subprocess
import sys

import numpy as np
import pandas as pd
import pyreadstat

from python.sas_worker import DatasetSession


def peak_bytes():
    if sys.platform == 'win32':
        from ctypes import wintypes
        class Counters(ctypes.Structure):
            _fields_ = [('size', wintypes.DWORD), ('faults', wintypes.DWORD)] + [
                (name, ctypes.c_size_t) for name in ('peak_working_set', 'working_set', 'peak_paged',
                'paged', 'peak_nonpaged', 'nonpaged', 'pagefile', 'peak_pagefile')]
        handle = ctypes.WinDLL('kernel32').GetCurrentProcess
        handle.restype = wintypes.HANDLE
        get_info = ctypes.WinDLL('psapi', use_last_error=True).GetProcessMemoryInfo
        get_info.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        get_info.restype = wintypes.BOOL
        stats = Counters()
        stats.size = ctypes.sizeof(stats)
        if not get_info(handle(), ctypes.byref(stats), stats.size):
            raise ctypes.WinError(ctypes.get_last_error())
        return stats.peak_working_set
    import resource
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == 'darwin' else 1024)


def generate(file, columns):
    seq = np.arange(1_000_000)
    frame = pd.DataFrame({'ID': seq.astype(float), 'GROUP': (seq % 100).astype(float),
                          'VALUE': (seq % 997).astype(float) / 10,
                          **{f'V{i:02}': ((seq + i) % (997 + i)).astype(float) for i in range(3, columns)}})
    pyreadstat.write_xport(frame, file, file_format_version=8)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--columns', type=int, choices=range(3, 51), default=3)
    parser.add_argument('--generate', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.generate:
        generate(args.generate, args.columns)
        return
    with TemporaryDirectory() as folder:
        file = str(Path(folder) / 'million.xpt')
        n = 1_000_000
        subprocess.run([sys.executable, '-m', 'scripts.benchmark_million', '--columns', str(args.columns), '--generate', file], check=True)
        baseline_peak = peak_bytes()
        started = perf_counter()
        session = DatasetSession(file, auto_detect_catalog=False)
        cold = (perf_counter() - started) * 1000
        open_peak = peak_bytes()
        cases = {
            'first_page': dict(offset=0, limit=500),
            'deep_page': dict(offset=999_500, limit=500),
            'filtered_sorted': dict(offset=100, limit=500, where_sql='"GROUP" = 3',
                                    order_by=[{'column': 'VALUE', 'direction': 'DESC'}]),
        }
        results = {}
        try:
            for name, options in cases.items():
                samples = []
                for _ in range(30):
                    t = perf_counter()
                    payload = session.query_rows(**options, columns=['ID', 'VALUE'])
                    json.dumps(payload, allow_nan=False)
                    samples.append((perf_counter() - t) * 1000)
                    assert len(payload['rows']) == 500
                    assert payload['totalFilteredRows'] == (10000 if name == 'filtered_sorted' else n)
                    if name == 'deep_page':
                        assert payload['rows'][0]['__rowNum__'] == 999_501
                results[name] = {'first_ms': round(samples[0], 2), 'p50_ms': round(median(samples), 2),
                                 'p95_ms': round(sorted(samples)[28], 2)}
        finally:
            session.close()
        process_peak = peak_bytes()
        print(json.dumps({'rows': n, 'columns': args.columns, 'file_bytes': Path(file).stat().st_size,
                          'open_ms': round(cold, 2), 'pages': results,
                          'baseline_peak_bytes': baseline_peak,
                          'open_peak_bytes': open_peak,
                          'open_peak_growth_bytes': max(0, open_peak - baseline_peak),
                          'process_peak_bytes': process_peak,
                          'process_peak_growth_bytes': max(0, process_peak - baseline_peak)}, indent=2))


if __name__ == '__main__':
    main()
