// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.25;

import {IMLDSAVerifier} from "mldsa/IMLDSAVerifier.sol";

/// @title PQVault
/// @notice Holds ETH and any ERC-20 (USDC, USDT, ...) and moves them only with an
///         ML-DSA-44 (FIPS 204) signature by its owner key. Anyone may submit a signed
///         call; the signature binds chain, vault, nonce, target, value, calldata and deadline.
/// @dev EXPERIMENTAL, NOT AUDITED. The verifier is Fireblocks' evm-ml-dsa-verifier (unaudited).
contract PQVault {
    bytes32 public constant EXECUTE_TAG = keccak256("ShieldAgent PQVault v1 execute");

    IMLDSAVerifier public immutable verifier;
    /// data contract holding prepare.py's blob of the owner's ML-DSA-44 public key
    address public immutable pkBlob;
    uint256 public nonce;

    event Executed(uint256 indexed nonce, address indexed to, uint256 value);

    error Expired();
    error BadSignature();

    constructor(IMLDSAVerifier verifier_, address pkBlob_) {
        verifier = verifier_;
        pkBlob = pkBlob_;
    }

    receive() external payable {}

    /// The 32 bytes the owner signs with ML-DSA-44 (empty context).
    function digest(address to, uint256 value, bytes calldata data, uint256 nonce_, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(EXECUTE_TAG, block.chainid, address(this), nonce_, to, value, keccak256(data), deadline)
        );
    }

    function execute(address to, uint256 value, bytes calldata data, uint256 deadline, bytes calldata signature)
        external
        returns (bytes memory result)
    {
        if (block.timestamp > deadline) revert Expired();
        uint256 n = nonce;
        bytes32 d = digest(to, value, data, n, deadline);
        if (!verifier.verify(pkBlob, abi.encodePacked(d), signature)) revert BadSignature();
        nonce = n + 1; // before the call: a re-entered execute needs a new signature
        bool ok;
        (ok, result) = to.call{value: value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
        emit Executed(n, to, value);
    }
}

/// @title PQVaultFactory
/// @notice Vault address = f(public key): it can receive funds before it is deployed, and
///         anyone can deploy it. The blob is not checked on-chain (the verifier cannot); the
///         wallet builds it from the owner's key and derives the address from it.
contract PQVaultFactory {
    uint256 internal constant BLOB_SIZE = 20_545;

    IMLDSAVerifier public immutable verifier;

    event VaultDeployed(address indexed vault, address indexed pkBlob);

    constructor(IMLDSAVerifier verifier_) {
        verifier = verifier_;
    }

    /// CREATE2 (salt 0) addresses of the key's data contract and of its vault.
    function addresses(bytes calldata blob) public view returns (address vault, address pkBlob) {
        pkBlob = _create2(keccak256(_blobInitCode(blob)));
        vault = _create2(keccak256(abi.encodePacked(type(PQVault).creationCode, abi.encode(verifier, pkBlob))));
    }

    function deploy(bytes calldata blob) external returns (address vault) {
        require(blob.length == BLOB_SIZE && blob[0] == 0x00, "PQVaultFactory: not a prepare.py blob");
        address pkBlob;
        (vault, pkBlob) = addresses(blob);
        if (pkBlob.code.length == 0) {
            bytes memory init = _blobInitCode(blob);
            address at;
            assembly ("memory-safe") {
                at := create2(0, add(init, 32), mload(init), 0)
            }
            require(at == pkBlob, "PQVaultFactory: blob deploy failed");
        }
        if (vault.code.length == 0) {
            require(address(new PQVault{salt: 0}(verifier, pkBlob)) == vault, "PQVaultFactory: vault deploy failed");
            emit VaultDeployed(vault, pkBlob);
        }
    }

    /// PUSH2 len, DUP1, PUSH1 12, PUSH1 0, CODECOPY, PUSH1 0, RETURN, then the blob as runtime code.
    function _blobInitCode(bytes calldata blob) internal pure returns (bytes memory) {
        return abi.encodePacked(hex"61", uint16(blob.length), hex"80600c6000396000f3", blob);
    }

    function _create2(bytes32 initCodeHash) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"ff", address(this), bytes32(0), initCodeHash)))));
    }
}
