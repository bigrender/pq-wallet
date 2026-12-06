// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.25;

import {console2} from "forge-std/Test.sol";
import {MLDSA44Verifier} from "mldsa/MLDSA44Verifier.sol";
import {PQBase} from "./PQBase.sol";

// A signature made by noble post-quantum (the wallet's library) must verify in
// the Fireblocks on-chain verifier, and a changed message or signature must not.
contract Verify44Test is PQBase {
    function test_noble_signature_verifies() public {
        MLDSA44Verifier verifier = _newVerifier();
        for (uint8 k = 1; k <= 3; ++k) {
            bytes32 seed = keccak256(abi.encode("seed", k));
            bytes memory message = abi.encodePacked(keccak256(abi.encode("message", k)));
            (bytes memory pk, bytes memory sig) = _sign(seed, message);
            address blob = _deploy(_prepare(pk));
            assertEq(blob.code.length, 20545, "blob size");

            uint256 g = gasleft();
            assertTrue(verifier.verify(blob, message, sig), "noble signature must verify");
            console2.log("verify gas", g - gasleft());

            bytes memory badMsg = bytes.concat(message);
            badMsg[31] ^= 0x01;
            assertFalse(verifier.verify(blob, badMsg, sig), "changed message must fail");
            bytes memory badSig = bytes.concat(sig);
            badSig[100] ^= 0x01;
            assertFalse(verifier.verify(blob, message, badSig), "changed signature must fail");
        }
    }
}
