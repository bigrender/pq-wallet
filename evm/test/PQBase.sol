// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.25;

import {Test} from "forge-std/Test.sol";
import {MLDSA44Verifier} from "mldsa/MLDSA44Verifier.sol";

/// Shared fixtures: the Keccak helper + verifier, noble signing and prepare.py through vm.ffi.
abstract contract PQBase is Test {
    bytes32 constant F1600_CODEHASH = 0x4afb4435879cdf8e50474c7aab2bc3a679caed432550ad6dba64f509309a817b;

    function _newVerifier() internal returns (MLDSA44Verifier) {
        string[] memory cmd = new string[](2);
        (cmd[0], cmd[1]) = ("/bin/cat", "evm-ml-dsa-verifier/helpers/f1600_170.hex");
        address helper = _deploy(vm.ffi(cmd));
        assertEq(helper.codehash, F1600_CODEHASH, "helper pin");
        return new MLDSA44Verifier(helper);
    }

    /// prepare.py output (20,545 bytes) for a 1,312-byte public key.
    function _prepare(bytes memory pk) internal returns (bytes memory) {
        string[] memory cmd = new string[](3);
        (cmd[0], cmd[1], cmd[2]) = ("python3", "evm-ml-dsa-verifier/prepare/prepare.py", vm.toString(pk));
        return vm.ffi(cmd);
    }

    function _deploy(bytes memory runtime) internal returns (address at) {
        bytes memory init = abi.encodePacked(hex"61", uint16(runtime.length), hex"80600c6000396000f3", runtime);
        assembly ("memory-safe") {
            at := create(0, add(init, 32), mload(init))
        }
        require(at != address(0) && at.code.length == runtime.length, "deploy");
    }

    // noble post-quantum ML-DSA-44, deterministic, empty context.
    function _sign(bytes32 seed, bytes memory message) internal returns (bytes memory pk, bytes memory sig) {
        string[] memory cmd = new string[](4);
        (cmd[0], cmd[1], cmd[2], cmd[3]) = ("node", "sign44.mjs", vm.toString(seed), vm.toString(message));
        bytes memory out = vm.ffi(cmd);
        assertEq(out.length, 1312 + 2420, "signer output");
        pk = new bytes(1312);
        sig = new bytes(2420);
        for (uint256 i; i < 1312; ++i) pk[i] = out[i];
        for (uint256 i; i < 2420; ++i) sig[i] = out[1312 + i];
    }
}
