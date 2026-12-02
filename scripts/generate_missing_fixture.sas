/* Run from the repository root with SAS 9.4. Synthetic regression data. */
libname fixture 'test/fixtures';
options fmtsearch=(fixture.missing28_formats);

proc format library=fixture.missing28_formats;
  value missdemo (fuzz=0)
    .A = 'Tagged A'
    1 -< 5 = 'Low range'
    5 - high = 'High range'
    other = 'Other value';
run;

data fixture.missing28;
  format value missdemo.;
  do value = ., ._, .A, .B, .C, .D, .E, .F, .G, .H, .I, .J, .K, .L,
             .M, .N, .O, .P, .Q, .R, .S, .T, .U, .V, .W, .X, .Y, .Z, 1, 5;
    id + 1;
    output;
  end;
run;

proc format library=fixture.missing28_formats cntlout=work.viewer_formats;
  select missdemo;
run;
proc export data=work.viewer_formats outfile='test/fixtures/missing28_formats.csv'
  dbms=csv replace;
run;

/* Expected labels produced by the SAS format engine, not the viewer. */
data _null_;
  set fixture.missing28;
  file 'test/fixtures/missing28_expected.txt' encoding='utf-8';
  length label $40;
  label = put(value, missdemo.);
  put label;
run;
