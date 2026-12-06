// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.25;

import {Script, console2} from "forge-std/Script.sol";
import {MLDSA44Verifier} from "mldsa/MLDSA44Verifier.sol";
import {PQVaultFactory} from "../src/PQVault.sol";
import {TestUSDC, TestUSDT} from "../src/TestTokens.sol";

/// Once per chain: Keccak helper, verifier, vault factory, test tokens.
///   forge script script/Deploy.s.sol --rpc-url <rpc> --broadcast ...
contract Deploy is Script {
    bytes32 constant F1600_CODEHASH = 0x4afb4435879cdf8e50474c7aab2bc3a679caed432550ad6dba64f509309a817b;

    function run() external {
        bytes memory runtime =
            vm.parseBytes(string.concat("0x", vm.readFile("evm-ml-dsa-verifier/helpers/f1600_170.hex")));
        bytes memory init = abi.encodePacked(hex"61", uint16(runtime.length), hex"80600c6000396000f3", runtime);
        vm.startBroadcast();
        address helper;
        assembly ("memory-safe") {
            helper := create(0, add(init, 32), mload(init))
        }
        require(helper.codehash == F1600_CODEHASH, "helper code hash");
        MLDSA44Verifier verifier = new MLDSA44Verifier(helper);
        PQVaultFactory factory = new PQVaultFactory(verifier);
        TestUSDC tusdc = new TestUSDC();
        TestUSDT tusdt = new TestUSDT();
        vm.stopBroadcast();
        console2.log("helper", helper);
        console2.log("verifier", address(verifier));
        console2.log("factory", address(factory));
        console2.log("tUSDC", address(tusdc));
        console2.log("tUSDT", address(tusdt));
    }
}
