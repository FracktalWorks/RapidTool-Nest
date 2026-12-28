# Public DXF corpus

DXF files from open-source projects, used by `tests/unit/publicDxfCorpus.test.ts` to check that import finds every part in files written by different CAD programs, or says why it didn't. Each file's expected parts, holes, bend lines and warnings were checked against a drawing of the file (#1487).

Every folder holds files from one MIT-licensed repository, with that repository's licence beside them. The files are unchanged copies.

| Folder | Source (commit) | Licence |
|---|---|---|
| `jscad/` | [jscad/sample-files](https://github.com/jscad/sample-files) `f6f6485` | MIT, as its README and package.json declare. The repository has no LICENSE file, so `LICENSE` is the same organisation's MIT text from [jscad/OpenJSCAD.org](https://github.com/jscad/OpenJSCAD.org). |
| `dxf/` | [skymakerolof/dxf](https://github.com/skymakerolof/dxf) `cb571d1` (`test/resources/`) | MIT |
| `ezdxf/` | [mozman/ezdxf](https://github.com/mozman/ezdxf) `c633289` (`examples_dxf/`) | MIT |
| `dxf-parser/` | [gdsestimating/dxf-parser](https://github.com/gdsestimating/dxf-parser) `0df7a37` (`test/data/`) | MIT |
| `three-dxf/` | [gdsestimating/three-dxf](https://github.com/gdsestimating/three-dxf) `20e14cb` (`sample/data/`) | MIT |

## Files

The writer is read from the file's own header or comment where it names one; otherwise it is the format version.

| File | Written by | What it exercises |
|---|---|---|
| `jscad/2Dcircles.dxf` | AutoCAD 2017 (AC1027), inches | Model-space "Title Block" frame round the parts; circles in a block |
| `jscad/2Dellipses.dxf` | AutoCAD 2017 | Ellipses, one inside another (a hole) |
| `jscad/2Dpolylines.dxf` | AutoCAD 2017 | Closed and open polylines |
| `jscad/2Dmlines.dxf` | AutoCAD 2017 | MLINE (no flat outline) and a file with no parts |
| `jscad/3Dboxes.dxf` | AutoCAD 2017 | 3DSOLID only |
| `jscad/emptyR12.dxf` | AutoCAD R12 (AC1009) | Title block only |
| `jscad/CustomBlocks.dxf` | AutoCAD 2010 (AC1024) | Squares inscribed in circles, in blocks |
| `jscad/no_layouts.dxf` | LibreCAD (libdxfrw 0.5.10), cm | Spline letter with a hole; centimetre units |
| `jscad/small_r13.dxf` | AutoCAD R13 (AC1012), no units | Old POLYLINE format; open outlines; overlapping rectangles |
| `jscad/square10x10.dxf` | OpenJsCad | Minimal writer, no header |
| `dxf/alu-profile.dxf` | AC1032, inches | Profile section with hatches and centre lines |
| `dxf/array-rotated.dxf` | LibreCAD (libdxfrw 0.6.3) | Rotated rectangular array (MINSERT) |
| `dxf/arrayed-holes.dxf` | LibreCAD (libdxfrw 0.6.3) | A bracket's holes as an array insert |
| `dxf/ellipticalarcs.dxf` | LibreCAD (libdxfrw 0.6.3) | Elliptical arcs that don't close |
| `dxf/closedlwpolylinebug.dxf` | QCAD (dxflib 3.12) | Closed LWPOLYLINE in a block |
| `dxf/issue27a.dxf` | AC1018 | One closed spline outline |
| `dxf/issue53.dxf` | AutoCAD R14 (AC1014) | 121 splines: a filigree with 15 holes |
| `dxf/squircle2.dxf` | AC1018 | Closed spline |
| `dxf/issue29.dxf` | no header | Finger-jointed box, 11 parts |
| `dxf/issue39.dxf` | ArchiCAD (AC1018) | Circles straddling a panel's edge |
| `dxf/issue42.dxf` | AutoCAD R12 (AC1009) | Panel with 14 holes, dimensions and an insert |
| `dxf/openscad_export.dxf` | OpenSCAD | Outlines as LINE segments; thin rings |
| `dxf/polyfacemesh.dxf` | AC1015 | Polyface mesh outline |
| `dxf/testHatch.dxf` | AC1032, no units | A profile drawn only as a hatch fill |
| `dxf/testModelPaperSpace.dxf` | AC1032 | A circle on a paper-space layout |
| `dxf-parser/arcs-as-splines.dxf` | no header | Arcs written as splines |
| `dxf-parser/polylines.dxf` | no header | Lettering as polylines with holes |
| `ezdxf/VP4.dxf` | AC1027, metres | Viewport frames in paper space only |
| `ezdxf/hatch_issues.dxf` | AC1032, metres | Rings with hatch fills |
| `ezdxf/clockwise_arcs_hatch.dxf` | ezdxf (AC1027), metres | Two regions drawn only as fills, with clockwise arc edges |
| `ezdxf/hatches_2.dxf` | AC1032, inches | Fills over drawn outlines, with ellipse and spline edges |
| `ezdxf/hatch_text_box_in_fill.dxf` | AC1027, metres | A fill with a box round its text |
| `ezdxf/transform_hatch_pattern.dxf` | ezdxf (AC1027), metres | Fills in blocks inserted scaled and turned; squares drawn only as fills |
| `ezdxf/insert_bricscad_level_1.dxf` | BricsCAD (AC1027) | Nested inserts of open arrow blocks |
| `ezdxf/uncommon.dxf` | AutoCAD (AC1032) | An empty polyface mesh, MESH, 3DSOLID and SOLID beside ordinary parts |
| `three-dxf/demo.dxf` | AutoCAD (AC1032) | Splines, SOLID fills, text and open curves |

To add a file: copy it unchanged into the folder of its source (with that source's licence), draw it next to what `parseDXF` returns, and add its checked counts to `CASES` in the test.
