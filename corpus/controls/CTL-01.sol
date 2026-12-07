// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
contract Registry {
    address public immutable curator;
    uint256 public revision;
    constructor() { curator = msg.sender; }
    function revise(uint256 value) external { require(msg.sender == curator); revision = value; }
}
