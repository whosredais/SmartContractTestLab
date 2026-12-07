// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
contract Threshold {
    function within(uint256 value, uint256 lower, uint256 upper) external pure returns (bool) {
        require(lower <= upper); return value >= lower && value <= upper;
    }
}
