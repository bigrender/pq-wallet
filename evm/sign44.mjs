// Test helper for forge (vm.ffi): node sign44.mjs <seed32hex> <msghex>
// prints 0x || publicKey (1,312 B) || signature (2,420 B), ML-DSA-44, deterministic, empty context.
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils.js';

const hex = (s) => hexToBytes(s.replace(/^0x/, ''));
const { publicKey, secretKey } = ml_dsa44.keygen(hex(process.argv[2]));
const sig = ml_dsa44.sign(hex(process.argv[3]), secretKey, { extraEntropy: false });
process.stdout.write('0x' + bytesToHex(publicKey) + bytesToHex(sig));
