// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.25;

import {console2} from "forge-std/Test.sol";
import {MLDSA44Verifier} from "mldsa/MLDSA44Verifier.sol";
import {PQVault, PQVaultFactory} from "../src/PQVault.sol";
import {PQBase} from "./PQBase.sol";
import {TestUSDC, TestUSDT} from "../src/TestTokens.sol";

contract PQVaultTest is PQBase {
    bytes32 constant SEED = keccak256("owner seed");
    address constant ALICE = address(0xA11CE);
    address constant RELAYER = address(0xBEEF);

    MLDSA44Verifier verifier;
    PQVaultFactory factory;
    bytes blob;
    PQVault vault;

    function setUp() public {
        verifier = _newVerifier();
        factory = new PQVaultFactory(verifier);
        (bytes memory pk,) = _sign(SEED, hex"00");
        blob = _prepare(pk);
        (address v,) = factory.addresses(blob);
        vault = PQVault(payable(v));
    }

    function _deployVault() internal {
        vm.prank(RELAYER);
        uint256 g = gasleft();
        assertEq(factory.deploy(blob), address(vault), "deployed at the predicted address");
        console2.log("deploy gas (blob + vault)", g - gasleft());
    }

    function _signed(address to, uint256 value, bytes memory data, uint256 deadline) internal returns (bytes memory sig) {
        bytes32 d = vault.digest(to, value, data, vault.nonce(), deadline);
        (, sig) = _sign(SEED, abi.encodePacked(d));
    }

    function test_receives_before_deploy_then_sends_eth() public {
        vm.deal(address(vault), 1 ether); // funds arrive at the counterfactual address
        assertEq(address(vault).code.length, 0);
        _deployVault();

        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _signed(ALICE, 0.25 ether, "", deadline);
        vm.prank(RELAYER);
        uint256 g = gasleft();
        vault.execute(ALICE, 0.25 ether, "", deadline, sig);
        console2.log("execute gas (ETH)", g - gasleft());
        assertEq(ALICE.balance, 0.25 ether);
        assertEq(address(vault).balance, 0.75 ether);
        assertEq(vault.nonce(), 1);

        vm.expectRevert(PQVault.BadSignature.selector); // the same signature again
        vault.execute(ALICE, 0.25 ether, "", deadline, sig);
    }

    function test_sends_usdc_and_usdt() public {
        TestUSDC usdc = new TestUSDC();
        TestUSDT usdt = new TestUSDT();
        usdc.mint(address(vault), 100e6);
        usdt.mint(address(vault), 100e6);
        _deployVault();
        uint256 deadline = block.timestamp + 600;

        bytes memory data = abi.encodeCall(TestUSDC.transfer, (ALICE, 40e6));
        bytes memory sig = _signed(address(usdc), 0, data, deadline);
        uint256 g = gasleft();
        vault.execute(address(usdc), 0, data, deadline, sig);
        console2.log("execute gas (USDC)", g - gasleft());
        data = abi.encodeCall(TestUSDT.transfer, (ALICE, 30e6));
        vault.execute(address(usdt), 0, data, deadline, _signed(address(usdt), 0, data, deadline));

        assertEq(usdc.balanceOf(ALICE), 40e6);
        assertEq(usdt.balanceOf(ALICE), 30e6);
        assertEq(usdc.balanceOf(address(vault)), 60e6);
        assertEq(usdt.balanceOf(address(vault)), 70e6);
    }

    function test_signature_does_not_carry_over() public {
        vm.deal(address(vault), 1 ether);
        _deployVault();
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _signed(ALICE, 0.1 ether, "", deadline);

        vm.expectRevert(PQVault.BadSignature.selector); // other recipient
        vault.execute(RELAYER, 0.1 ether, "", deadline, sig);
        vm.expectRevert(PQVault.BadSignature.selector); // other amount
        vault.execute(ALICE, 0.2 ether, "", deadline, sig);
        vm.expectRevert(PQVault.BadSignature.selector); // other deadline
        vault.execute(ALICE, 0.1 ether, "", deadline + 1, sig);

        // ponytail: constants, because via-IR re-reads block.chainid after vm.chainId changes it
        vm.chainId(8453); // other chain (the signature was made for foundry's 31337)
        vm.expectRevert(PQVault.BadSignature.selector);
        vault.execute(ALICE, 0.1 ether, "", deadline, sig);
        vm.chainId(31337);

        // same key, other vault (another factory): the signature names the vault
        PQVaultFactory other = new PQVaultFactory(verifier);
        PQVault vault2 = PQVault(payable(other.deploy(blob)));
        vm.deal(address(vault2), 1 ether);
        vm.expectRevert(PQVault.BadSignature.selector);
        vault2.execute(ALICE, 0.1 ether, "", deadline, sig);

        vault.execute(ALICE, 0.1 ether, "", deadline, sig); // still good where it was meant
        assertEq(ALICE.balance, 0.1 ether);
    }

    function test_expired_and_failed_calls() public {
        vm.deal(address(vault), 1 ether);
        _deployVault();
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _signed(ALICE, 2 ether, "", deadline); // more than the vault holds

        vm.expectRevert(); // the call fails, so nothing happens and the nonce stays
        vault.execute(ALICE, 2 ether, "", deadline, sig);
        assertEq(vault.nonce(), 0);

        vm.warp(deadline + 1);
        vm.expectRevert(PQVault.Expired.selector);
        vault.execute(ALICE, 2 ether, "", deadline, sig);
    }

    function test_factory_rejects_non_blob_and_is_idempotent() public {
        vm.expectRevert(bytes("PQVaultFactory: not a prepare.py blob"));
        factory.deploy(hex"00");
        _deployVault();
        assertEq(factory.deploy(blob), address(vault), "second deploy returns the same vault");
    }
}
