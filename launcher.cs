using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.IO.Pipes;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

internal static class Launcher
{
    private const long MaxLogBytes = 1024 * 1024;
    private static int logWarning;

    private static void Notice(string message)
    {
        Console.WriteLine("info string Fusion: " + message.Replace('\r', ' ').Replace('\n', ' '));
    }

    private static string UserDirectory(string variable, string fallback)
    {
        string value = Environment.GetEnvironmentVariable(variable);
        if (String.IsNullOrEmpty(value)) return fallback;
        if (!Path.IsPathRooted(value)) throw new InvalidOperationException(variable + " must be an absolute path.");
        return Path.GetFullPath(value);
    }

    private static string HashName(string value)
    {
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
    }

    private static void Log(string message)
    {
        try
        {
            string directory = UserDirectory("FUSION_LOG_DIR",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Fusion"));
            Directory.CreateDirectory(directory);
            string file = Path.Combine(directory, "fusion-engine-log.txt");
            string key = WindowsIdentity.GetCurrent().User.Value + "|" + Path.GetFullPath(file).ToUpperInvariant();
            using (var mutex = new Mutex(false, "Global\\FusionLog-" + HashName(key)))
            {
                bool acquired = false;
                try
                {
                    try { acquired = mutex.WaitOne(2000); }
                    catch (AbandonedMutexException) { acquired = true; }
                    if (!acquired) throw new IOException("Log is busy.");
                    string line = DateTime.UtcNow.ToString("o") + " " + message.Replace('\r', ' ').Replace('\n', ' ');
                    if (line.Length > 8192) line = line.Substring(0, 8192);
                    byte[] bytes = Encoding.UTF8.GetBytes(line + Environment.NewLine);
                    using (var stream = new FileStream(file, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read))
                    {
                        if (stream.Length + bytes.Length > MaxLogBytes) stream.SetLength(0);
                        stream.Seek(0, SeekOrigin.End);
                        stream.Write(bytes, 0, bytes.Length);
                    }
                }
                finally { if (acquired) mutex.ReleaseMutex(); }
            }
        }
        catch (Exception error)
        {
            if (Interlocked.Exchange(ref logWarning, 1) == 0)
                Notice("log unavailable: " + error.Message);
        }
    }

    private static string ExtractRuntime()
    {
        var assembly = Assembly.GetExecutingAssembly();
        string id;
        using (var stream = assembly.GetManifestResourceStream("FusionPayloadId"))
        using (var reader = new StreamReader(stream, Encoding.ASCII)) id = reader.ReadToEnd();
        if (id.Length != 64 || !System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-f0-9]{64}$"))
            throw new InvalidDataException("Invalid bundled runtime identifier.");

        string root = UserDirectory("FUSION_CACHE_DIR",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Fusion", "runtime-cache"));
        Directory.CreateDirectory(root);
        string target = Path.Combine(root, id);
        string runtime = Path.Combine(target, "Fusion Runtime.exe");
        string marker = Path.Combine(target, "fusion-payload-id.txt");
        string mutexKey = WindowsIdentity.GetCurrent().User.Value + "|" + Path.GetFullPath(target).ToUpperInvariant();
        using (var mutex = new Mutex(false, "Global\\FusionExtract-" + HashName(mutexKey)))
        {
            bool acquired = false;
            try
            {
                try { acquired = mutex.WaitOne(TimeSpan.FromMinutes(5)); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) throw new IOException("Timed out waiting for the runtime extraction.");
                if (File.Exists(runtime) && File.Exists(marker) && File.ReadAllText(marker) == id) return runtime;
                if (Directory.Exists(target))
                    throw new IOException("The cached runtime is incomplete. Remove the cache directory: " + target);

                string staging = Path.Combine(root, "extract-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(staging);
                try
                {
                    using (var payload = assembly.GetManifestResourceStream("FusionPayload"))
                    using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
                    {
                        string prefix = Path.GetFullPath(staging) + Path.DirectorySeparatorChar;
                        foreach (var entry in zip.Entries)
                        {
                            string relative = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                            string destination = Path.GetFullPath(Path.Combine(staging, relative));
                            if (!destination.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                            {
                                if (destination == Path.GetFullPath(staging) && entry.Name == "") continue;
                                throw new InvalidDataException("Invalid runtime archive path: " + entry.FullName);
                            }
                            if (entry.Name == "") Directory.CreateDirectory(destination);
                            else
                            {
                                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                                entry.ExtractToFile(destination);
                            }
                        }
                    }
                    if (!File.Exists(Path.Combine(staging, "Fusion Runtime.exe")))
                        throw new InvalidDataException("The bundled runtime is incomplete.");
                    File.WriteAllText(Path.Combine(staging, "fusion-payload-id.txt"), id);
                    Directory.Move(staging, target);
                }
                finally
                {
                    if (Directory.Exists(staging)) Directory.Delete(staging, true);
                }
                return runtime;
            }
            finally { if (acquired) mutex.ReleaseMutex(); }
        }
    }

    private static int Main(string[] args)
    {
        Log("Fusion starting");
        try { return Run(); }
        catch (Exception error)
        {
            Log("Fatal: " + error);
            Notice("error: " + error.Message);
            return 1;
        }
    }

    private static int Run()
    {
        string runtime = ExtractRuntime();
        var bytes = new byte[16];
        using (var random = RandomNumberGenerator.Create()) random.GetBytes(bytes);
        string name = "fusion-" + BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,
            PipeAccessRights.FullControl, AccessControlType.Allow));
        using (var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, security))
        using (var child = new Process())
        {
            bool started = false;
            child.StartInfo = new ProcessStartInfo(runtime, "--fusion-pipe=" + name) {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardError = true, RedirectStandardOutput = true,
                WorkingDirectory = Path.GetDirectoryName(runtime)
            };
            child.StartInfo.EnvironmentVariables.Remove("NODE_OPTIONS");
            child.StartInfo.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            try
            {
                if (!child.Start()) throw new IOException("Could not start Fusion runtime.");
                started = true;
                child.ErrorDataReceived += (sender, eventArgs) => { if (eventArgs.Data != null) Log(eventArgs.Data); };
                child.OutputDataReceived += (sender, eventArgs) => { if (eventArgs.Data != null) Log(eventArgs.Data); };
                child.BeginErrorReadLine();
                child.BeginOutputReadLine();
                var connection = pipe.WaitForConnectionAsync();
                if (Task.WaitAny(connection, Task.Run(() => child.WaitForExit()), Task.Delay(30000)) != 0)
                    throw new IOException("Fusion runtime did not connect.");
                connection.GetAwaiter().GetResult();
                using (var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, true) { AutoFlush = true })
                using (var reader = new StreamReader(pipe, Encoding.UTF8, false, 4096, true))
                {
                    Task.Run(() => {
                        try
                        {
                            string command;
                            while ((command = Console.In.ReadLine()) != null)
                            {
                                if (command.Trim() == "uci")
                                {
                                    Notice("licence notices: " + Path.GetDirectoryName(runtime));
                                    Notice("Stockfish WASM project: https://github.com/nmrugg/stockfish.js");
                                    Notice("Maia model source: https://github.com/CSSLab/maia-platform-frontend/blob/0013cc8e6ec52c88f5b3d694781d4cc8427cb91a/public/maia3/maia3_simplified.onnx");
                                }
                                writer.WriteLine(command);
                                if (command.Trim() == "quit") return;
                            }
                            if (!child.HasExited) child.Kill();
                        }
                        catch (Exception error) { Log("Input: " + error.Message); }
                    });
                    string line;
                    while ((line = reader.ReadLine()) != null) Console.WriteLine(line);
                }
                if (!child.WaitForExit(5000)) throw new IOException("Fusion runtime did not exit.");
                if (child.ExitCode != 0) Notice("error: runtime exited with code " + child.ExitCode);
                return child.ExitCode;
            }
            catch
            {
                if (started && !child.HasExited) {
                    child.Kill();
                    child.WaitForExit(5000);
                }
                throw;
            }
            finally
            {
                if (started && child.HasExited)
                {
                    string cache = Path.Combine(Path.GetTempPath(),
                        "acas-fusion-runtime-" + child.Id + "-" + name.Substring(7));
                    for (int attempt = 0; attempt < 10 && Directory.Exists(cache); attempt++)
                    {
                        try { Directory.Delete(cache, true); }
                        catch (IOException error)
                        {
                            if (attempt == 9) Log("Could not remove runtime cache: " + error.Message);
                            else Thread.Sleep(100);
                        }
                        catch (UnauthorizedAccessException error)
                        {
                            if (attempt == 9) Log("Could not remove runtime cache: " + error.Message);
                            else Thread.Sleep(100);
                        }
                    }
                }
            }
        }
    }
}
