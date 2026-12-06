// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.25;

/// Test tokens with no value, for testnets only. Anyone can mint up to 1,000 per call.
/// TestUSDC returns bool from transfer like USDC; TestUSDT returns nothing like Tether's USDT.
abstract contract TestToken {
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;

    event Transfer(address indexed from, address indexed to, uint256 value);

    function mint(address to, uint256 amount) external {
        require(amount <= 1_000e6, "max 1,000 per mint");
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function _transfer(address to, uint256 amount) internal {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
    }
}

contract TestUSDC is TestToken {
    string public constant name = "Test USD Coin (no value)";
    string public constant symbol = "tUSDC";

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(to, amount);
        return true;
    }
}

contract TestUSDT is TestToken {
    string public constant name = "Test Tether USD (no value)";
    string public constant symbol = "tUSDT";

    function transfer(address to, uint256 amount) external {
        _transfer(to, amount);
    }
}
