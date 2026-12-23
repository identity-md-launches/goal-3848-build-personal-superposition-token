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
    VectorVm private constant vm = VectorVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function setUp() public {
        vm.chainId(11155111);
    }

    function _accept(Place place, address account, bytes32[] memory proof, uint256 id) private {
        require(place.nextId() == id && place.ownerOf(id) == address(place), "inventory");
        require(place.isAllowed(account, proof), "membership");
        vm.prank(account);
        uint256 received = place.claim(proof);
        require(received == id && place.nextId() == id + 1, "allocation");
        require(place.claimed(account) && place.claimantOf(id) == account, "claim record");
        require(place.ownerOf(id) == account, "delivery");
    }

    function _reject(Place place, address account, bytes32[] memory proof) private {
        require(!place.isAllowed(account, proof), "unexpected membership");
        vm.expectRevert(Place.InvalidProof.selector);
        vm.prank(account);
        place.claim(proof);
        require(!place.claimed(account) && place.nextId() == 1, "invalid claim consumed");
        require(place.ownerOf(1) == address(place) && place.claimantOf(1) == address(0), "inventory changed");
    }

    function testTreasurySingleton() public {
        Place place = new Place(V.SINGLE);
        (address account, bytes32[] memory proof) = V.single(0);
        require(account == place.treasury() && proof.length == 0, "singleton");
        require(V.SINGLE == keccak256(abi.encodePacked(account)), "packed leaf");
        _accept(place, account, proof, 1);
    }

    function testEvenPrefix() public {
        Place place = new Place(V.EVEN);
        for (uint256 i; i < 4; ++i) {
            (address account, bytes32[] memory proof) = V.even(i);
            _accept(place, account, proof, i + 1);
        }
    }

    function testOddIdsFollowClaimOrderInBothDirections() public {
        Place forward = new Place(V.ODD);
        Place reverse = new Place(V.ODD);
        for (uint256 i; i < 5; ++i) {
            (address account, bytes32[] memory proof) = V.odd(i);
            _accept(forward, account, proof, i + 1);
            (account, proof) = V.odd(4 - i);
            if (i == 0) require(proof.length == 1 && proof[0] == V.EVEN, "promoted tail");
            _accept(reverse, account, proof, i + 1);
        }
    }

    function testWrongLeafEncoding() public {
        (address account, bytes32[] memory proof) = V.single(0);
        _reject(new Place(keccak256(abi.encode(account))), account, proof);
        _reject(new Place(keccak256(abi.encodePacked(V.SINGLE))), account, proof);
    }

    function testSubstitutionAndSiblingMutations() public {
        Place place = new Place(V.ODD);
        (address first, bytes32[] memory proof) = V.odd(0);
        (address second,) = V.odd(1);
        _reject(place, second, proof);
        (proof[0], proof[1]) = (proof[1], proof[0]);
        _reject(place, first, proof);
        (proof[0], proof[1]) = (proof[1], proof[0]);
        proof[2] ^= bytes32(uint256(1));
        _reject(place, first, proof);
        proof[2] ^= bytes32(uint256(1));
        _accept(place, first, proof, 1);
    }

    function testTransferDoesNotResetClaim() public {
        Place place = new Place(V.ODD);
        (address first, bytes32[] memory proof) = V.odd(0);
        (address recipient, bytes32[] memory otherProof) = V.odd(1);
        _accept(place, first, proof, 1);
        vm.prank(first);
        place.transferFrom(first, recipient, 1);
        require(place.balanceOf(first) == 0 && place.isAllowed(first, proof), "proof still valid");
        vm.expectRevert(Place.AlreadyClaimed.selector);
        vm.prank(first);
        place.claim(proof);
        require(place.ownerOf(1) == recipient && place.claimantOf(1) == first, "claim history");
        require(place.claimed(first) && !place.claimed(recipient), "address entitlement");
        _accept(place, recipient, otherProof, 2);
    }
}
