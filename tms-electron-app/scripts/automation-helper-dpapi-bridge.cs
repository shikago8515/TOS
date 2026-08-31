using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;

internal static class Program
{
    private const int MaxPlaintextBytes = 16 * 1024;
    private const int MaxProtectedBytes = 32 * 1024;
    private const int MaxBase64Bytes = 64 * 1024;
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("TOS-Automation-Helper/TrustedDevice/v1");

    private static int Main(string[] args)
    {
        if (args == null || args.Length != 1)
        {
            return 2;
        }

        try
        {
            if (string.Equals(args[0], "protect", StringComparison.Ordinal))
            {
                return Protect();
            }
            if (string.Equals(args[0], "unprotect", StringComparison.Ordinal))
            {
                return Unprotect();
            }
            return 2;
        }
        catch
        {
            Console.Error.WriteLine("DPAPI bridge operation failed.");
            return 1;
        }
    }

    private static int Protect()
    {
        byte[] plaintext = ReadLimited(Console.OpenStandardInput(), MaxPlaintextBytes);
        if (plaintext.Length == 0 || Array.IndexOf(plaintext, (byte)0) >= 0)
        {
            return 2;
        }

        byte[] protectedBytes = ProtectedData.Protect(plaintext, Entropy, DataProtectionScope.CurrentUser);
        if (protectedBytes.Length == 0 || protectedBytes.Length > MaxProtectedBytes)
        {
            return 1;
        }

        WriteBytes(Encoding.ASCII.GetBytes(Convert.ToBase64String(protectedBytes)));
        return 0;
    }

    private static int Unprotect()
    {
        byte[] encodedBytes = ReadLimited(Console.OpenStandardInput(), MaxBase64Bytes);
        string encoded = Encoding.ASCII.GetString(encodedBytes).Trim();
        if (encoded.Length == 0)
        {
            return 2;
        }

        byte[] protectedBytes = Convert.FromBase64String(encoded);
        if (protectedBytes.Length == 0 || protectedBytes.Length > MaxProtectedBytes)
        {
            return 2;
        }

        byte[] plaintext = ProtectedData.Unprotect(protectedBytes, Entropy, DataProtectionScope.CurrentUser);
        if (plaintext.Length == 0 || plaintext.Length > MaxPlaintextBytes || Array.IndexOf(plaintext, (byte)0) >= 0)
        {
            return 1;
        }

        WriteBytes(plaintext);
        return 0;
    }

    private static byte[] ReadLimited(Stream input, int maximumBytes)
    {
        using (MemoryStream buffer = new MemoryStream())
        {
            byte[] chunk = new byte[4096];
            while (true)
            {
                int read = input.Read(chunk, 0, chunk.Length);
                if (read <= 0)
                {
                    break;
                }
                if (buffer.Length + read > maximumBytes)
                {
                    throw new InvalidDataException("DPAPI bridge input is too large.");
                }
                buffer.Write(chunk, 0, read);
            }
            return buffer.ToArray();
        }
    }

    private static void WriteBytes(byte[] value)
    {
        Stream output = Console.OpenStandardOutput();
        output.Write(value, 0, value.Length);
        output.Flush();
    }
}
