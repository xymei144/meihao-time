using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace MeiHaoTime;

public static class ScriptDecryptor
{
    public static string Decrypt(string text, string keyTablePath)
    {
        text = text.Trim();
        const string magic = "WBXJS1.";
        if (!text.StartsWith(magic, StringComparison.Ordinal))
            throw new ArgumentException("not a WeBox encrypted script");

        var b64 = text[magic.Length..].Trim().Replace('-', '+').Replace('_', '/');
        b64 += new string('=', (4 - b64.Length % 4) % 4);
        var payload = Convert.FromBase64String(b64);
        if (payload.Length < 30) throw new ArgumentException("encrypted script is too short");

        var keyId = payload[0];
        var keys = JsonNode.Parse(File.ReadAllText(keyTablePath))?.AsObject()
                   ?? throw new ArgumentException("missing script key table");
        var keyB64 = keys[keyId.ToString()]?.GetValue<string>()
                     ?? throw new ArgumentException("unsupported script key id: " + keyId);
        var key = Convert.FromBase64String(keyB64);

        var nonce = payload[1..13];
        var ciphertext = payload[13..^16];
        var tag = payload[^16..];
        var aad = Encoding.ASCII.GetBytes($"WBXJS{keyId}.").Concat(new[] { keyId }).ToArray();
        var plain = new byte[ciphertext.Length];
        using var aes = new AesGcm(key, 16);
        aes.Decrypt(nonce, ciphertext, tag, plain, aad);
        return Encoding.UTF8.GetString(plain);
    }
}
