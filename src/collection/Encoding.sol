// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

library Encoding {
    function decimal(uint256 n) internal pure returns (string memory) {
        uint256 length = 1;
        for (uint256 t = n; t >= 10; t /= 10) {
            ++length;
        }
        bytes memory out = new bytes(length);
        do {
            out[--length] = bytes1(uint8(48 + n % 10));
            n /= 10;
        } while (length != 0);
        return string(out);
    }

    function hexAddress(address account) internal pure returns (string memory) {
        bytes memory out = new bytes(42);
        out[0] = "0";
        out[1] = "x";
        uint160 n = uint160(account);
        for (uint256 i = 42; i > 2;) {
            out[--i] = bytes16("0123456789abcdef")[n & 15];
            n >>= 4;
        }
        return string(out);
    }

    function base64(bytes memory data) internal pure returns (string memory) {
        bytes memory table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        bytes memory out = new bytes(4 * ((data.length + 2) / 3));
        uint256 j;
        for (uint256 i; i < data.length; i += 3) {
            uint256 group = uint256(uint8(data[i])) << 16;
            if (i + 1 < data.length) group |= uint256(uint8(data[i + 1])) << 8;
            if (i + 2 < data.length) group |= uint8(data[i + 2]);
            out[j++] = table[group >> 18];
            out[j++] = table[(group >> 12) & 63];
            out[j++] = i + 1 < data.length ? table[(group >> 6) & 63] : bytes1("=");
            out[j++] = i + 2 < data.length ? table[group & 63] : bytes1("=");
        }
        return string(out);
    }
}
