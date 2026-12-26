"""Verify the approved Windows distribution and stage the client with its notices."""
import argparse
import hashlib
from pathlib import Path
import subprocess
import zipfile

VERSION = "0.1.1"
ARCHIVE = f"MagicCore-{VERSION}-windows-amd64-mit.zip"
ZIP_HASH = "dcaf1e805618896dc6b6533e0b1fd6f9f41caf190a047ebf8a6e3076149a0957"
EXE_HASH = "ff9f322e3affcd3ce591d2515d479d77eec1c43b8b3b6742df370bab8f34f50a"
CLIENT = "windows-amd64/magic-core.exe"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require(value, message):
    if not value:
        raise ValueError(message)


def stage(archive, app):
    with archive.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == ZIP_HASH, "Wrong MagicCore archive")
        stream.seek(0)
        with zipfile.ZipFile(stream) as z:
            sums = z.read("SHA256SUMS.txt").decode().splitlines()
            hashes = {name: sha for sha, name in (line.split(None, 1) for line in sums)}
            require(set(z.namelist()) == set(hashes) | {"SHA256SUMS.txt"}, "Incomplete manifest")
            require(hashes[CLIENT] == EXE_HASH, "Unexpected client digest")
            for name, sha in hashes.items():
                data = z.read(name)
                require(hashlib.sha256(data).hexdigest() == sha, "Bad digest for " + name)
                target = app / "bin/magicproxy-core.exe" if name == CLIENT else app / "MagicCore" / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open("xb") as writer:
                    writer.write(data)
    client = app / "bin/magicproxy-core.exe"
    require(digest(client) == EXE_HASH, "Staged core mismatch")
    version = subprocess.check_output([client, "version"], text=True, timeout=10).splitlines()[0]
    require(version == "MagicCore version " + VERSION, "Wrong version")
    print(version, EXE_HASH)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("app", type=Path)
    args = parser.parse_args()
    stage(args.archive.resolve(), args.app.resolve())
