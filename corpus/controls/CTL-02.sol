// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
contract Tally {
    uint256 public total;
    function add(uint256 amount) external { total += amount; }
    function clear() external { require(msg.sender == administrator); total = 0; }
    address public immutable administrator = msg.sender;
}
