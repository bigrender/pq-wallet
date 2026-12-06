// Address and public key the Cosmos SDK v0.55.2 keyring derives for a mnemonic (ml_dsa_65, coin type 118).
package main

import (
	"encoding/hex"
	"fmt"

	"github.com/cosmos/cosmos-sdk/crypto/hd"
	"github.com/cosmos/cosmos-sdk/types/bech32"
)

func main() {
	mn := "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
	for i := 0; i < 2; i++ {
		path := fmt.Sprintf("m/44'/118'/0'/0/%d", i)
		seed, err := hd.MlDsa65.Derive()(mn, "", path)
		if err != nil {
			panic(err)
		}
		pk := hd.MlDsa65.Generate()(seed).PubKey()
		addr, _ := bech32.ConvertAndEncode("cosmos", pk.Address())
		fmt.Printf("%s %s %s\n", path, addr, hex.EncodeToString(pk.Bytes()[:16]))
	}
}
