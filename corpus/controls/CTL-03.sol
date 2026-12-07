// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
contract Map {
    mapping(address => bytes32) private values;
    function write(bytes32 value) external { values[msg.sender] = value; }
    function read(address account) external view returns (bytes32) { return values[account]; }
}
