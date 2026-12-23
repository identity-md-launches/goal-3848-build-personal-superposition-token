// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Encoding} from "./collection/Encoding.sol";

import {PlaceAccounts} from "./accounts/PlaceAccounts.sol";

interface IPlaceReceiver {
    function onERC721Received(address operator, address from, uint256 id, bytes calldata data) external returns (bytes4);
}

/// @notice 3,000 places: 1..60 the founder's, 61..1530 the individuals' pool, 1531..3000 the organisations' pool.
/// A proof admits its caller to one group's pool. It never reserves a particular place.
contract Place is PlaceAccounts {
    string public constant name = "place";
    string public constant symbol = "P$T";
    address public constant treasury = 0x4e0fA57Bde726079356537E2F34d671E9F41ADbc;
    uint256 public constant totalSupply = 3000;
    uint256 private constant FOUNDER_LAST = 60;
    uint256 private constant INDIVIDUAL_LAST = 1530;
    bytes32 public immutable individualsRoot;
    bytes32 public immutable organisationsRoot;
    address public immutable founder;
    uint256 public nextIndividualId = FOUNDER_LAST + 1;
    uint256 public nextOrganisationId = INDIVIDUAL_LAST + 1;
    mapping(address => bool) public claimedIndividual;
    mapping(address => bool) public claimedOrganisation;
    mapping(uint256 => address) private owners;
    mapping(address => uint256) private balances;
    mapping(uint256 => uint256) private moves;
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

    constructor(bytes32 individualsRoot_, bytes32 organisationsRoot_, address founder_) {
        if (individualsRoot_ == 0 || organisationsRoot_ == 0) revert InvalidRoot();
        if (founder_ == address(0) || founder_ == address(this)) revert InvalidAddress();
        individualsRoot = individualsRoot_;
        organisationsRoot = organisationsRoot_;
        founder = founder_;
        balances[founder_] = FOUNDER_LAST;
        balances[address(this)] = totalSupply - FOUNDER_LAST;
        emit ConsecutiveTransfer(1, FOUNDER_LAST, address(0), founder_);
        emit ConsecutiveTransfer(FOUNDER_LAST + 1, totalSupply, address(0), address(this));
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == 0x80ac58cd || id == 0x5b5e139f || id == 0x2a55205a;
    }

    function royaltyInfo(uint256, uint256 salePrice) external pure returns (address, uint256) {
        return (treasury, salePrice / 50);
    }

    function isIndividual(address account, bytes32[] calldata proof) public view returns (bool) {
        return _isMember(individualsRoot, account, proof);
    }

    function isOrganisation(address account, bytes32[] calldata proof) public view returns (bool) {
        return _isMember(organisationsRoot, account, proof);
    }

    function _isMember(bytes32 root, address account, bytes32[] calldata proof) private pure returns (bool) {
        bytes32 h = keccak256(abi.encodePacked(account));
        for (uint256 i; i < proof.length; ++i) {
            bytes32 p = proof[i];
            h = h < p ? keccak256(abi.encodePacked(h, p)) : keccak256(abi.encodePacked(p, h));
        }
        return h == root;
    }

    /// @notice Gives the caller the individuals' next place.
    function claimIndividual(bytes32[] calldata proof) external returns (uint256 id) {
        if (claiming) revert ReentrantClaim();
        if (claimedIndividual[msg.sender]) revert AlreadyClaimed();
        id = nextIndividualId;
        if (id > INDIVIDUAL_LAST) revert SoldOut();
        if (!isIndividual(msg.sender, proof)) revert InvalidProof();
        claimedIndividual[msg.sender] = true;
        nextIndividualId = id + 1;
        _deliver(id);
    }

    /// @notice Gives the caller the organisations' next place.
    function claimOrganisation(bytes32[] calldata proof) external returns (uint256 id) {
        if (claiming) revert ReentrantClaim();
        if (claimedOrganisation[msg.sender]) revert AlreadyClaimed();
        id = nextOrganisationId;
        if (id > totalSupply) revert SoldOut();
        if (!isOrganisation(msg.sender, proof)) revert InvalidProof();
        claimedOrganisation[msg.sender] = true;
        nextOrganisationId = id + 1;
        _deliver(id);
    }

    /// @dev Both claims share one guard, so a receiver cannot enter either from its callback.
    function _deliver(uint256 id) private {
        claiming = true;
        claimantOf[id] = msg.sender;
        _move(address(this), msg.sender, id);
        _activateAccount(id);
        emit Claimed(msg.sender, id);
        _receive(msg.sender, address(this), id, "");
        claiming = false;
    }

    /// @notice Creates the account of a founder place. A claim creates the account of every other place.
    function activateAccount(uint256 id) external returns (address account) {
        // The collection owns every unclaimed place and never calls itself.
        if (msg.sender != ownerOf(id)) revert Unauthorized();
        return _activateAccount(id);
    }

    function balanceOf(address account) external view returns (uint256) {
        if (account == address(0)) revert InvalidAddress();
        return balances[account];
    }

    function ownerOf(uint256 id) public view override returns (address) {
        if (id == 0 || id > totalSupply) revert InvalidId();
        // A claim or transfer materializes an owner slot. Tokens cannot burn.
        address owner = owners[id];
        if (owner != address(0)) return owner;
        return _isFounderPlace(id) ? founder : address(this);
    }

    /// @notice Zero while a pool holds the place, one for its first holder, then one more for each transfer.
    function ownershipEpoch(uint256 id) public view override returns (uint256) {
        return _isFounderPlace(id) ? moves[id] + 1 : moves[id];
    }

    function _isFounderPlace(uint256 id) private pure returns (bool) {
        return id != 0 && id <= FOUNDER_LAST;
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
        address account = _checkRecipient(id, to);
        // A moved founder place may not have an account yet. Its address must still be visible to cycle checks.
        if (_isFounderPlace(id)) _registerAccount(id, account);
        delete approvals[id];
        --balances[from];
        ++balances[to];
        owners[id] = to;
        ++moves[id];
        emit Transfer(from, to, id);
    }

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

    /// @notice SHA-256 of the JSON bytes that tokenURI encodes. It changes when the place changes hands.
    function receiptOf(uint256 id) external view returns (bytes32) {
        return sha256(_json(id));
    }

    function _json(uint256 id) private view returns (bytes memory) {
        address owner = ownerOf(id);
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
            '","tile_id":null,"holder_address":',
            _addressOrNull(owner == address(this) ? address(0) : owner),
            ',"words":null,"place_value":1,"bound_key":',
            _addressOrNull(claimantOf[id]),
            "}"
        );
    }

    function _addressOrNull(address account) private pure returns (string memory) {
        return account == address(0) ? "null" : string.concat('"', Encoding.hexAddress(account), '"');
    }
}
