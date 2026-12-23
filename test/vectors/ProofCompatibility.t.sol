// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Place} from "../../src/Place.sol";
import {PlaceVectors as V} from "./PlaceVectors.sol";

interface VectorVm {
    function prank(address caller) external;
    function expectRevert(bytes4 selector) external;
    function chainId(uint256 id) external;
}

contract ProofCompatibilityTest {
    address private constant FOUNDER = address(0xf01);
    VectorVm private constant vm = VectorVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function setUp() public {
        vm.chainId(11155111);
    }

    /// The individuals' pool under test, with an unrelated organisations' tree.
    function _place(bytes32 root) private returns (Place) {
        return new Place(root, V.ORGANISATIONS, FOUNDER);
    }

    function _accept(Place place, address account, bytes32[] memory proof, uint256 id) private {
        require(place.nextIndividualId() == id && place.ownerOf(id) == address(place), "inventory");
        require(place.isIndividual(account, proof), "membership");
        vm.prank(account);
        uint256 received = place.claimIndividual(proof);
        require(received == id && place.nextIndividualId() == id + 1, "allocation");
        require(place.claimedIndividual(account) && place.claimantOf(id) == account, "claim record");
        require(place.ownerOf(id) == account, "delivery");
    }

    function _acceptOrganisation(Place place, address account, bytes32[] memory proof, uint256 id) private {
        require(place.nextOrganisationId() == id && place.ownerOf(id) == address(place), "inventory");
        require(place.isOrganisation(account, proof), "membership");
        vm.prank(account);
        uint256 received = place.claimOrganisation(proof);
        require(received == id && place.nextOrganisationId() == id + 1, "allocation");
        require(place.claimedOrganisation(account) && place.claimantOf(id) == account, "claim record");
        require(place.ownerOf(id) == account, "delivery");
    }

    function _reject(Place place, address account, bytes32[] memory proof) private {
        uint256 id = place.nextIndividualId();
        require(!place.isIndividual(account, proof), "unexpected membership");
        vm.expectRevert(Place.InvalidProof.selector);
        vm.prank(account);
        place.claimIndividual(proof);
        require(!place.claimedIndividual(account) && place.nextIndividualId() == id, "invalid claim consumed");
        require(place.ownerOf(id) == address(place) && place.claimantOf(id) == address(0), "inventory changed");
    }

    function _rejectOrganisation(Place place, address account, bytes32[] memory proof) private {
        uint256 id = place.nextOrganisationId();
        require(!place.isOrganisation(account, proof), "unexpected membership");
        vm.expectRevert(Place.InvalidProof.selector);
        vm.prank(account);
        place.claimOrganisation(proof);
        require(!place.claimedOrganisation(account) && place.nextOrganisationId() == id, "invalid claim consumed");
        require(place.ownerOf(id) == address(place) && place.claimantOf(id) == address(0), "inventory changed");
    }

    function testTreasurySingletonInBothPools() public {
        Place place = new Place(V.SINGLE, V.SINGLE, FOUNDER);
        (address account, bytes32[] memory proof) = V.single(0);
        require(account == place.treasury() && proof.length == 0, "singleton");
        require(V.SINGLE == keccak256(abi.encodePacked(account)), "packed leaf");
        _accept(place, account, proof, 61);
        _acceptOrganisation(place, account, proof, 1531);
    }

    function testEachTreeOpensOnlyItsOwnPool() public {
        Place place = _place(V.ODD);
        for (uint256 i; i < 5; ++i) {
            (address account, bytes32[] memory proof) = V.odd(i);
            _rejectOrganisation(place, account, proof);
            _accept(place, account, proof, 61 + i);
        }
        for (uint256 i; i < 3; ++i) {
            (address account, bytes32[] memory proof) = V.organisations(i);
            require(!place.isIndividual(account, proof), "crossed trees");
            _acceptOrganisation(place, account, proof, 1531 + i);
        }
        (address shared,) = V.odd(4);
        require(place.claimedIndividual(shared) && place.claimedOrganisation(shared), "member of both");
        require(place.balanceOf(shared) == 2, "one place per group");
    }

    function testEvenPrefix() public {
        Place place = _place(V.EVEN);
        for (uint256 i; i < 4; ++i) {
            (address account, bytes32[] memory proof) = V.even(i);
            _accept(place, account, proof, 61 + i);
        }
    }

    function testOddIdsFollowClaimOrderInBothDirections() public {
        Place forward = _place(V.ODD);
        Place reverse = _place(V.ODD);
        for (uint256 i; i < 5; ++i) {
            (address account, bytes32[] memory proof) = V.odd(i);
            _accept(forward, account, proof, 61 + i);
            (account, proof) = V.odd(4 - i);
            if (i == 0) require(proof.length == 1 && proof[0] == V.EVEN, "promoted tail");
            _accept(reverse, account, proof, 61 + i);
        }
    }

    function testWrongLeafEncoding() public {
        (address account, bytes32[] memory proof) = V.single(0);
        _reject(_place(keccak256(abi.encode(account))), account, proof);
        _reject(_place(keccak256(abi.encodePacked(V.SINGLE))), account, proof);
    }

    function testSubstitutionAndSiblingMutations() public {
        Place place = _place(V.ODD);
        (address first, bytes32[] memory proof) = V.odd(0);
        (address second,) = V.odd(1);
        _reject(place, second, proof);
        (proof[0], proof[1]) = (proof[1], proof[0]);
        _reject(place, first, proof);
        (proof[0], proof[1]) = (proof[1], proof[0]);
        proof[2] ^= bytes32(uint256(1));
        _reject(place, first, proof);
        proof[2] ^= bytes32(uint256(1));
        _accept(place, first, proof, 61);
    }

    function testTransferDoesNotResetClaim() public {
        Place place = _place(V.ODD);
        (address first, bytes32[] memory proof) = V.odd(0);
        (address recipient, bytes32[] memory otherProof) = V.odd(1);
        _accept(place, first, proof, 61);
        vm.prank(first);
        place.transferFrom(first, recipient, 61);
        require(place.balanceOf(first) == 0 && place.isIndividual(first, proof), "proof still valid");
        vm.expectRevert(Place.AlreadyClaimed.selector);
        vm.prank(first);
        place.claimIndividual(proof);
        require(place.ownerOf(61) == recipient && place.claimantOf(61) == first, "claim history");
        require(place.claimedIndividual(first) && !place.claimedIndividual(recipient), "address entitlement");
        _accept(place, recipient, otherProof, 62);
    }
}
