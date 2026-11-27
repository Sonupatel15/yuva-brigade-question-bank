package auth

import (
	"encoding/binary"
	"math/bits"
)

// Argon2id (RFC 9106, version 0x13), single-threaded evaluation of any lane count.

const (
	argonBlockWords = 128
	argonSyncPoints = 4
	argonVersion    = 0x13
	argonTypeID     = 2
)

type argonBlock [argonBlockWords]uint64

// Argon2idKey derives keyLen bytes from password and salt.
func Argon2idKey(password, salt []byte, time, memoryKiB uint32, threads uint8, keyLen uint32) []byte {
	lanes := uint32(threads)
	h0 := argonInitHash(password, salt, time, memoryKiB, lanes, keyLen)
	memory := memoryKiB / (argonSyncPoints * lanes) * (argonSyncPoints * lanes)
	if memory < 2*argonSyncPoints*lanes {
		memory = 2 * argonSyncPoints * lanes
	}
	B := argonInitBlocks(&h0, memory, lanes)
	argonProcess(B, time, memory, lanes)
	return argonExtract(B, memory, lanes, keyLen)
}

func argonInitHash(password, salt []byte, time, memory, lanes, keyLen uint32) [72]byte {
	var params [24]byte
	binary.LittleEndian.PutUint32(params[0:], lanes)
	binary.LittleEndian.PutUint32(params[4:], keyLen)
	binary.LittleEndian.PutUint32(params[8:], memory)
	binary.LittleEndian.PutUint32(params[12:], time)
	binary.LittleEndian.PutUint32(params[16:], argonVersion)
	binary.LittleEndian.PutUint32(params[20:], argonTypeID)
	s := newBlake2b(64)
	s.write(params[:])
	var l [4]byte
	for _, part := range [][]byte{password, salt, nil, nil} { // secret and associated data unused
		binary.LittleEndian.PutUint32(l[:], uint32(len(part)))
		s.write(l[:])
		s.write(part)
	}
	var h0 [72]byte
	copy(h0[:], s.sum())
	return h0
}

// argonHashLong is the variable-length hash H' from RFC 9106 section 3.3.
func argonHashLong(out, in []byte) {
	var lenBuf [4]byte
	binary.LittleEndian.PutUint32(lenBuf[:], uint32(len(out)))
	if len(out) <= 64 {
		s := newBlake2b(len(out))
		s.write(lenBuf[:])
		s.write(in)
		copy(out, s.sum())
		return
	}
	s := newBlake2b(64)
	s.write(lenBuf[:])
	s.write(in)
	v := s.sum()
	copy(out, v[:32])
	pos := 32
	for len(out)-pos > 64 {
		v = blake2bSum(v, 64)
		copy(out[pos:], v[:32])
		pos += 32
	}
	v = blake2bSum(v, len(out)-pos)
	copy(out[pos:], v)
}

func argonInitBlocks(h0 *[72]byte, memory, lanes uint32) []argonBlock {
	var buf [1024]byte
	B := make([]argonBlock, memory)
	laneLen := memory / lanes
	for lane := uint32(0); lane < lanes; lane++ {
		j := lane * laneLen
		binary.LittleEndian.PutUint32(h0[68:], lane)
		for k := uint32(0); k < 2; k++ {
			binary.LittleEndian.PutUint32(h0[64:], k)
			argonHashLong(buf[:], h0[:])
			for i := range B[j+k] {
				B[j+k][i] = binary.LittleEndian.Uint64(buf[i*8:])
			}
		}
	}
	return B
}

func argonProcess(B []argonBlock, time, memory, lanes uint32) {
	laneLen := memory / lanes
	segLen := laneLen / argonSyncPoints
	for n := uint32(0); n < time; n++ {
		for slice := uint32(0); slice < argonSyncPoints; slice++ {
			for lane := uint32(0); lane < lanes; lane++ {
				argonSegment(B, n, slice, lane, memory, time, lanes, laneLen, segLen)
			}
		}
	}
}

func argonSegment(B []argonBlock, n, slice, lane, memory, time, lanes, laneLen, segLen uint32) {
	var addresses, in, zero argonBlock
	dataIndependent := n == 0 && slice < argonSyncPoints/2
	if dataIndependent {
		in[0], in[1], in[2] = uint64(n), uint64(lane), uint64(slice)
		in[3], in[4], in[5] = uint64(memory), uint64(time), argonTypeID
	}
	index := uint32(0)
	if n == 0 && slice == 0 {
		index = 2
		if dataIndependent {
			in[6]++
			argonG(&addresses, &in, &zero, false)
			argonG(&addresses, &addresses, &zero, false)
		}
	}
	offset := lane*laneLen + slice*segLen + index
	for index < segLen {
		prev := offset - 1
		if index == 0 && slice == 0 {
			prev += laneLen
		}
		var random uint64
		if dataIndependent {
			if index%argonBlockWords == 0 {
				in[6]++
				argonG(&addresses, &in, &zero, false)
				argonG(&addresses, &addresses, &zero, false)
			}
			random = addresses[index%argonBlockWords]
		} else {
			random = B[prev][0]
		}
		ref := argonIndexAlpha(random, laneLen, segLen, lanes, n, slice, lane, index)
		argonG(&B[offset], &B[prev], &B[ref], n > 0)
		index++
		offset++
	}
}

func argonIndexAlpha(random uint64, laneLen, segLen, lanes, n, slice, lane, index uint32) uint32 {
	refLane := uint32(random>>32) % lanes
	if n == 0 && slice == 0 {
		refLane = lane
	}
	m, s := 3*segLen, ((slice+1)%argonSyncPoints)*segLen
	if lane == refLane {
		m += index
	}
	if n == 0 {
		m, s = slice*segLen, 0
		if slice == 0 || lane == refLane {
			m += index
		}
	}
	if index == 0 || lane == refLane {
		m--
	}
	p := random & 0xFFFFFFFF
	p = (p * p) >> 32
	p = (p * uint64(m)) >> 32
	return refLane*laneLen + uint32((uint64(s)+uint64(m)-(p+1))%uint64(laneLen))
}

// argonG is the compression function G; with xor=true it XORs into out (passes after the first).
func argonG(out, x, y *argonBlock, xor bool) {
	var r argonBlock
	for i := range r {
		r[i] = x[i] ^ y[i]
	}
	q := r
	for i := 0; i < argonBlockWords; i += 16 {
		blamka(&q[i], &q[i+1], &q[i+2], &q[i+3], &q[i+4], &q[i+5], &q[i+6], &q[i+7],
			&q[i+8], &q[i+9], &q[i+10], &q[i+11], &q[i+12], &q[i+13], &q[i+14], &q[i+15])
	}
	for i := 0; i < argonBlockWords/8; i += 2 {
		blamka(&q[i], &q[i+1], &q[16+i], &q[16+i+1], &q[32+i], &q[32+i+1], &q[48+i], &q[48+i+1],
			&q[64+i], &q[64+i+1], &q[80+i], &q[80+i+1], &q[96+i], &q[96+i+1], &q[112+i], &q[112+i+1])
	}
	if xor {
		for i := range q {
			out[i] ^= r[i] ^ q[i]
		}
	} else {
		for i := range q {
			out[i] = r[i] ^ q[i]
		}
	}
}

func gb(a, b, c, d *uint64) {
	*a = *a + *b + 2*uint64(uint32(*a))*uint64(uint32(*b))
	*d = bits.RotateLeft64(*d^*a, -32)
	*c = *c + *d + 2*uint64(uint32(*c))*uint64(uint32(*d))
	*b = bits.RotateLeft64(*b^*c, -24)
	*a = *a + *b + 2*uint64(uint32(*a))*uint64(uint32(*b))
	*d = bits.RotateLeft64(*d^*a, -16)
	*c = *c + *d + 2*uint64(uint32(*c))*uint64(uint32(*d))
	*b = bits.RotateLeft64(*b^*c, -63)
}

func blamka(v0, v1, v2, v3, v4, v5, v6, v7, v8, v9, v10, v11, v12, v13, v14, v15 *uint64) {
	gb(v0, v4, v8, v12)
	gb(v1, v5, v9, v13)
	gb(v2, v6, v10, v14)
	gb(v3, v7, v11, v15)
	gb(v0, v5, v10, v15)
	gb(v1, v6, v11, v12)
	gb(v2, v7, v8, v13)
	gb(v3, v4, v9, v14)
}

func argonExtract(B []argonBlock, memory, lanes, keyLen uint32) []byte {
	laneLen := memory / lanes
	final := B[memory-1]
	for lane := uint32(0); lane < lanes-1; lane++ {
		for i, v := range B[lane*laneLen+laneLen-1] {
			final[i] ^= v
		}
	}
	var buf [1024]byte
	for i, v := range final {
		binary.LittleEndian.PutUint64(buf[i*8:], v)
	}
	key := make([]byte, keyLen)
	argonHashLong(key, buf[:])
	return key
}
