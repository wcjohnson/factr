import { access, constants } from 'node:fs/promises';
import { findFactorioBinaryPath } from '../dist/factorio/find-factorio.js';

const binary =
  process.env.FACTR_INTEGRATION_FACTORIO || (await findFactorioBinaryPath());
if (!binary) {
  throw new Error(
    'Factorio executable not found; set FACTR_INTEGRATION_FACTORIO to run test:all',
  );
}
try {
  await access(binary, constants.X_OK);
} catch (error) {
  throw new Error(`Cannot access Factorio executable: ${binary}`, {
    cause: error,
  });
}
process.env.FACTR_INTEGRATION_FACTORIO = binary;
