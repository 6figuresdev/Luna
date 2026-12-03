// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @dev Minimal stand-in for the ERC-8004 Identity Registry, used only to rehearse examples/register-agent.ts locally.
contract MockIdentityRegistry {
    uint256 public lastId;
    mapping(uint256 => address) private _owners;
    mapping(uint256 => string) private _uris;

    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);

    function register(string calldata agentURI) external returns (uint256 id) {
        id = ++lastId;
        _owners[id] = msg.sender;
        _uris[id] = agentURI;
        emit Registered(id, agentURI, msg.sender);
    }

    function ownerOf(uint256 id) external view returns (address) {
        return _owners[id];
    }

    function tokenURI(uint256 id) external view returns (string memory) {
        return _uris[id];
    }
}
