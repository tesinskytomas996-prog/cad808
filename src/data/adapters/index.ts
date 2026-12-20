import { dxfAdapter } from './dxf';
import { igesFormatCapabilities } from './iges';
import { objAdapter } from './obj';
import { stepFormatCapabilities } from './step';
import { stlAdapter } from './stl';
import { svgAdapter } from './svg';
import type { FormatCapabilities } from './types';

export * from './types';
export * from './stl';
export * from './obj';
export * from './step';
export * from './iges';
export * from './dxf';
export * from './dxfContourImport';
export * from './profileSource';
export * from './jsonHttpProfileSource';
export * from './folderProfileSource';
export * from './pdfVectorImport';
export * from './svg';

export const ALL_EXCHANGE_FORMATS: readonly FormatCapabilities[] = [
  stlAdapter,
  objAdapter,
  stepFormatCapabilities,
  igesFormatCapabilities,
  dxfAdapter,
  svgAdapter,
];
