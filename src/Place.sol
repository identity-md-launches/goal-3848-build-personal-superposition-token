// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Encoding} from "./collection/Encoding.sol";

interface IPlaceReceiver {
    function onERC721Received(address operator, address from, uint256 id, bytes calldata data) external returns (bytes4);
}

contract Place {
    string public constant name = "place";
    string public constant symbol = "P$T";
    address public constant treasury = 0x4e0fA57Bde726079356537E2F34d671E9F41ADbc;
    uint256 public constant totalSupply = 3000;
    bytes32 public immutable merkleRoot;
    uint256 public nextId = 1;
    mapping(address => bool) public claimed;
    mapping(uint256 => address) public claimantOf;
    mapping(uint256 => uint256) public ownershipEpoch;
    mapping(uint256 => address) private owners;
    mapping(address => uint256) private balances;
    mapping(uint256 => address) private approvals;
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    bool private claiming;

    event ConsecutiveTransfer(
        uint256 indexed fromTokenId, uint256 toTokenId, address indexed fromAddress, address indexed toAddress
    );
    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event Claimed(address indexed account, uint256 indexed tokenId);

    error InvalidRoot();
    error InvalidId();
    error InvalidAddress();
    error Unauthorized();
    error ReentrantClaim();
    error AlreadyClaimed();
    error SoldOut();
    error InvalidProof();
    error UnsafeReceiver();

    constructor(bytes32 root_) {
        if (root_ == 0) revert InvalidRoot();
        merkleRoot = root_;
        balances[address(this)] = totalSupply;
        emit ConsecutiveTransfer(1, totalSupply, address(0), address(this));
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == 0x80ac58cd || id == 0x5b5e139f || id == 0x2a55205a;
    }

    function royaltyInfo(uint256, uint256 salePrice) external pure returns (address, uint256) {
        return (treasury, salePrice / 50);
    }

    function isAllowed(address account, bytes32[] calldata proof) public view returns (bool) {
        bytes32 h = keccak256(abi.encodePacked(account));
        for (uint256 i; i < proof.length; ++i) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encodePacked(h, p)) : keccak256(abi.encodePacked(p, h));
        }
        return h == merkleRoot;
    }

    function claim(bytes32[] calldata proof) external returns (uint256 id) {
        if (claiming) revert ReentrantClaim();
        if (claimed[msg.sender]) revert AlreadyClaimed();
        id = nextId;
        if (id > totalSupply) revert SoldOut();
        if (!isAllowed(msg.sender, proof)) revert InvalidProof();
        claiming = true;
        claimed[msg.sender] = true;
        claimantOf[id] = msg.sender;
        nextId = id + 1;
        _move(address(this), msg.sender, id);
        emit Claimed(msg.sender, id);
        _receive(msg.sender, address(this), id, "");
        claiming = false;
    }

    function balanceOf(address account) external view returns (uint256) {
        if (account == address(0)) revert InvalidAddress();
        return balances[account];
    }

    function ownerOf(uint256 id) public view returns (address) {
        if (id == 0 || id > totalSupply) revert InvalidId();
        // Only a successful claim materializes an owner slot. Tokens cannot burn.
        address owner = owners[id];
        return owner == address(0) ? address(this) : owner;
    }

    function getApproved(uint256 id) external view returns (address) {
        ownerOf(id);
        return approvals[id];
    }

    function approve(address spender, uint256 id) external {
        address owner = ownerOf(id);
        if (owner == address(this) || spender == owner || (msg.sender != owner && !isApprovedForAll[owner][msg.sender]))
        {
            revert Unauthorized();
        }
        approvals[id] = spender;
        emit Approval(owner, spender, id);
    }

    function setApprovalForAll(address operator, bool approved) external {
        if (operator == msg.sender || msg.sender == address(this)) revert Unauthorized();
        isApprovedForAll[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function transferFrom(address from, address to, uint256 id) public {
        address owner = ownerOf(id);
        if (
            owner == address(this) || owner != from
                || (msg.sender != owner && msg.sender != approvals[id] && !isApprovedForAll[owner][msg.sender])
        ) revert Unauthorized();
        _move(from, to, id);
    }

    function safeTransferFrom(address from, address to, uint256 id) external {
        safeTransferFrom(from, to, id, "");
    }

    function safeTransferFrom(address from, address to, uint256 id, bytes memory data) public {
        transferFrom(from, to, id);
        _receive(to, from, id, data);
    }

    function _move(address from, address to, uint256 id) private {
        if (to == address(0) || to == address(this)) revert InvalidAddress();
        delete approvals[id];
        --balances[from];
        ++balances[to];
        owners[id] = to;
        ++ownershipEpoch[id];
        emit Transfer(from, to, id);
        _onOwnershipChange(from, to, id);
    }

    /// Override for account activation and cycle rejection before receiver callbacks.
    function _onOwnershipChange(address from, address to, uint256 id) internal virtual {}

    function _receive(address to, address from, uint256 id, bytes memory data) private {
        if (
            to.code.length != 0
                && IPlaceReceiver(to).onERC721Received(msg.sender, from, id, data)
                    != IPlaceReceiver.onERC721Received.selector
        ) revert UnsafeReceiver();
    }

    function tokenURI(uint256 id) external view returns (string memory) {
        return string.concat("data:application/json;base64,", Encoding.base64(_json(id)));
    }

    function receiptOf(uint256 id) external view returns (bytes32) {
        return sha256(_json(id));
    }

    function _json(uint256 id) private view returns (bytes memory) {
        ownerOf(id);
        address original = claimantOf[id];
        string memory key = original == address(0) ? "null" : string.concat('"', Encoding.hexAddress(original), '"');
        string memory number = Encoding.decimal(id);
        return abi.encodePacked(
            '{"id":',
            number,
            ',"chainId":',
            Encoding.decimal(block.chainid),
            ',"collection":"',
            Encoding.hexAddress(address(this)),
            '","name":"place #',
            number,
            '","tile":null,"address":null,"words":null,"$PLACE":1,"bound_key":',
            key,
            "}"
        );
    }
}
