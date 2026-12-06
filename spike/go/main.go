// Cross-check circl ML-DSA-65 (what CometBFT/Cosmos uses) against noble (JS).
// go run . gen > go.json ; go run . verify < js.json
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"

	"github.com/cloudflare/circl/sign/mldsa/mldsa65"
)

type row struct{ Seed, Pub, Msg, Sig string }

func seeds() [][32]byte {
	var a, b [32]byte
	for i := range a {
		a[i] = byte(i)
		b[i] = 0xff
	}
	return [][32]byte{a, b, sha256.Sum256([]byte("shieldagent"))}
}

func main() {
	msg := []byte("cosmos ml-dsa-65 cross check")
	if len(os.Args) > 1 && os.Args[1] == "verify" {
		var rows []row
		if err := json.NewDecoder(os.Stdin).Decode(&rows); err != nil {
			panic(err)
		}
		ok := 0
		for _, r := range rows {
			pb, _ := hex.DecodeString(r.Pub)
			var pk mldsa65.PublicKey
			if err := pk.UnmarshalBinary(pb); err != nil {
				panic(err)
			}
			m, _ := hex.DecodeString(r.Msg)
			s, _ := hex.DecodeString(r.Sig)
			good := mldsa65.Verify(&pk, m, nil, s)
			bad := mldsa65.Verify(&pk, append(m, 0), nil, s) // tampered message must fail
			fmt.Printf("go verifies js sig: %v, tampered rejected: %v\n", good, !bad)
			if good && !bad {
				ok++
			}
		}
		if ok != len(rows) {
			os.Exit(1)
		}
		return
	}
	var out []row
	for _, sd := range seeds() {
		pk, sk := mldsa65.NewKeyFromSeed(&sd)
		sig := make([]byte, mldsa65.SignatureSize)
		if err := mldsa65.SignTo(sk, msg, nil, false, sig); err != nil { // deterministic, empty context, as CometBFT
			panic(err)
		}
		pb, _ := pk.MarshalBinary()
		out = append(out, row{hex.EncodeToString(sd[:]), hex.EncodeToString(pb), hex.EncodeToString(msg), hex.EncodeToString(sig)})
	}
	json.NewEncoder(os.Stdout).Encode(out)
}
