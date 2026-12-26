using System.Diagnostics;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace WingAdvisorDesktop;

internal static class HostPolicy
{
    private const string ExecutableHash = "015710149D4FEB8A2021A74D9CD285BB954222481F23BF01C9607CE1A58BDD69";
    private const string ManagedHash = "C60D4DFB87243AC22022F146671A32774E62ADEC0F4EF3272D0D0A8C2DC09553";
    private static readonly Uri ProductionHome = new("http://127.0.0.1:8803/");

    public static Uri Home()
    {
#if DEBUG
        var marker = System.IO.Path.Combine(AppContext.BaseDirectory, "wing-test-origin.txt");
        var testOrigin = System.IO.File.Exists(marker) ? System.IO.File.ReadAllText(marker).Trim() : null;
        if (!string.IsNullOrWhiteSpace(testOrigin) && Uri.TryCreate(testOrigin, UriKind.Absolute, out var test) &&
            test.Scheme == "http" && test.Host == "127.0.0.1" && test.AbsolutePath == "/" && test.Query == "")
            return test;
#endif
        return ProductionHome;
    }

    public static bool Allowed(string address, Uri home, bool allowBlank)
    {
        if (allowBlank && address == "about:blank") return true;
        return Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme == "http" &&
            uri.Host == "127.0.0.1" && uri.Port == home.Port && uri.UserInfo == "";
    }

    public static void VerifyService(Uri home)
    {
#if DEBUG
        if (home != ProductionHome) return;
#endif
        if (home != ProductionHome) throw new InvalidOperationException("The dashboard address is not allowed.");
        var listeners = ListenerOwners(home.Port);
        if (listeners.Count != 1 || listeners[0].Address != IPAddress.Loopback.ToString())
            throw new InvalidOperationException("The expected loopback service is not the only listener on port 8803.");
        using var process = Process.GetProcessById(listeners[0].Pid);
        var expected = System.IO.Path.GetFullPath(System.IO.Path.Combine(AppContext.BaseDirectory,
            "..", "wing-inspector-companion-ready", "WingAudioEngineerBridge.exe"));
        var executable = process.MainModule?.FileName;
        if (executable is null || !string.Equals(executable, expected, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("The service executable is not the verified local Advisor.");
        using var file = System.IO.File.OpenRead(executable);
        if (!string.Equals(Convert.ToHexString(SHA256.HashData(file)), ExecutableHash, StringComparison.Ordinal))
            throw new InvalidOperationException("The local Advisor executable has changed.");
        using var managed = System.IO.File.OpenRead(System.IO.Path.ChangeExtension(executable, ".dll"));
        if (!string.Equals(Convert.ToHexString(SHA256.HashData(managed)), ManagedHash, StringComparison.Ordinal))
            throw new InvalidOperationException("The local Advisor service code has changed.");
    }

    private static List<(string Address, int Pid)> ListenerOwners(int port)
    {
        var size = 0;
        const int insufficientBuffer = 122;
        if (GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, 3, 0) != insufficientBuffer || size <= 0)
            throw new InvalidOperationException("The local listener list could not be read.");
        var buffer = Marshal.AllocHGlobal(size);
        try
        {
            var result = GetExtendedTcpTable(buffer, ref size, false, 2, 3, 0);
            if (result != 0) throw new InvalidOperationException($"The local listener list could not be read ({result}).");
            var count = Marshal.ReadInt32(buffer);
            var rowSize = Marshal.SizeOf<TcpRow>();
            if (count < 0 || count > (size - sizeof(int)) / rowSize)
                throw new InvalidOperationException("The local listener list is invalid.");
            var matches = new List<(string Address, int Pid)>();
            for (var index = 0; index < count; index++)
            {
                var row = Marshal.PtrToStructure<TcpRow>(IntPtr.Add(buffer, sizeof(int) + index * rowSize));
                var localPort = (ushort)IPAddress.NetworkToHostOrder((short)row.LocalPort);
                if (localPort == port)
                    matches.Add((new IPAddress(BitConverter.GetBytes(row.LocalAddress)).ToString(), checked((int)row.OwningPid)));
            }
            return matches;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TcpRow
    {
        public uint State, LocalAddress, LocalPort, RemoteAddress, RemotePort, OwningPid;
    }

    [DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern int GetExtendedTcpTable(IntPtr table, ref int size, bool order, int family, int tableClass, int reserved);
}
