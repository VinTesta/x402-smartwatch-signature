// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title United States Dollar Testa (USDT)
/// @notice Stablecoin de demonstração, 1:1 com o dólar, 6 casas decimais (como o USDC).
/// @dev Implementa EIP-3009 (transferWithAuthorization): é isso que permite ao x402 (esquema "exact")
///      mover tokens com uma simples assinatura off-chain do pagador, sem ele pagar gas.
contract USDT is ERC20, EIP712, Ownable {
    // keccak256("TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)")
    bytes32 public constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH =
        0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267;

    mapping(address => mapping(bytes32 => bool)) private _authorizationStates;

    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);

    constructor(address initialOwner)
        // Inicializa classe mãe de ERC20
        ERC20("United States Dollar Testa", "USDT")
        // Inicializa classe mãe de EIP712 (Assinatura)
        EIP712("United States Dollar Testa", "1")
        Ownable(initialOwner)
    {}

    // Indica quantas casas decimais de precisão vamos usar
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mint livre para o dono (é um token de teste).
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }

    // Get com as autorizações de transferência
    function authorizationState(address authorizer, bytes32 nonce) external view returns (bool) {
        return _authorizationStates[authorizer][nonce];
    }

    function version() external pure returns (string memory) {
        return "1";
    }

    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // Variante (v, r, s) — a que o facilitator x402 usa para assinaturas ECDSA de 65 bytes.
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        _transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, abi.encodePacked(r, s, v));
    }

    // Variante com bytes (ERC-1271 / carteiras de contrato).
    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) external {
        _transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, signature);
    }

    function _transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes memory signature
    ) internal {
        // Verifica se a autorização ainda é válida
        require(block.timestamp > validAfter, "USDT: authorization is not yet valid");
        require(block.timestamp < validBefore, "USDT: authorization is expired");
        require(!_authorizationStates[from][nonce], "USDT: authorization is used");

        bytes32 structHash = keccak256(
            abi.encode(TRANSFER_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce)
        );
        bytes32 digest = _hashTypedDataV4(structHash);
        require(SignatureChecker.isValidSignatureNow(from, digest, signature), "USDT: invalid signature");

        // Invalida a autorização para evitar replay
        _authorizationStates[from][nonce] = true;
        emit AuthorizationUsed(from, nonce);
        _transfer(from, to, value);
    }
}
