// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
contract Inventory {
    mapping(address => uint256) public units;
    function register(uint256 amount) external { require(amount > 0); units[msg.sender] = amount; }
    function remove(uint256 amount) external { require(units[msg.sender] >= amount); units[msg.sender] -= amount; }
}
