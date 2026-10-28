import topPlateDxf from '../../../tests/fixtures/Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf?raw';
import zFrame1Dxf from '../../../tests/fixtures/Z_Frame 1_T_1.2mm.dxf?raw';
import zFrame2Dxf from '../../../tests/fixtures/Z_Frame_2_T_1.2mm.dxf?raw';
import zFrame3Dxf from '../../../tests/fixtures/Z_Frame_3_T_1.2mm.dxf?raw';
import zFrame4Dxf from '../../../tests/fixtures/Z_Frame_4_T_1.2mm.dxf?raw';
import mosaicDxf from '../../../tests/fixtures/Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf?raw';

export interface SampleFixture {
  name: string;
  content: string;
  description: string;
}

export const SAMPLE_SHEET_METAL_FIXTURES: SampleFixture[] = [
  { name: 'Top_Plate_Sheet_Metal_Section_T_1.2mm.dxf', content: topPlateDxf, description: 'Plate with 25 interior holes & 4 bend lines' },
  { name: 'Z_Frame 1_T_1.2mm.dxf', content: zFrame1Dxf, description: 'Z-bracket frame 1 with bend lines' },
  { name: 'Z_Frame_2_T_1.2mm.dxf', content: zFrame2Dxf, description: 'Z-bracket frame 2 with bend lines' },
  { name: 'Z_Frame_3_T_1.2mm.dxf', content: zFrame3Dxf, description: 'Z-bracket frame 3 with bend lines' },
  { name: 'Z_Frame_4_T_1.2mm.dxf', content: zFrame4Dxf, description: 'Z-bracket frame 4 with bend lines' },
];

export const SAMPLE_MOSAIC_FIXTURE: SampleFixture = {
  name: 'Abstract Geometric Mosaic Bauhaus Pattern--Geometric-Bauhaus-Abstract-Pattern-Vector.dxf',
  content: mosaicDxf,
  description: '85 complex irregular Bauhaus mosaic parts with spline curves',
};
