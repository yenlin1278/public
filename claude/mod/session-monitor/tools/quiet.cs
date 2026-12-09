// Runs a console program with no console window, its output passed through.
//
// A program with no console of its own (the Claude desktop app's engine) that
// starts a console program makes Windows open a console window for it. This
// launcher is itself a windowless program: it starts the command with no
// window, copies its standard output and error to its own, and exits with its
// exit code. Usage: quiet.exe <program> [arguments...]
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

static class Quiet
{
    static int Main(string[] args)
    {
        if (args.Length == 0)
        {
            Write(Console.OpenStandardError(), "usage: quiet <program> [arguments...]\n");
            return 2;
        }
        var info = new ProcessStartInfo(args[0], CommandLineOf(args, 1));
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        Process child;
        try
        {
            child = Process.Start(info);
        }
        catch (Exception e)
        {
            Write(Console.OpenStandardError(), "quiet: cannot start " + args[0] + ": " + e.Message + "\n");
            return 127;
        }
        using (child)
        {
            var err = new Thread(() => Copy(child.StandardError.BaseStream, Console.OpenStandardError()));
            err.Start();
            Copy(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
            err.Join();
            child.WaitForExit();
            return child.ExitCode;
        }
    }

    /** Copies a stream to the end; a destination that is gone takes nothing more. */
    static void Copy(Stream from, Stream to)
    {
        var buffer = new byte[65536];
        int n;
        while ((n = from.Read(buffer, 0, buffer.Length)) > 0)
        {
            try { to.Write(buffer, 0, n); to.Flush(); }
            catch (IOException) { }
        }
    }

    static void Write(Stream to, string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        try { to.Write(bytes, 0, bytes.Length); to.Flush(); }
        catch (IOException) { }
    }

    /** The arguments from `start` on, quoted as the C runtime reads them back. */
    static string CommandLineOf(string[] args, int start)
    {
        var line = new StringBuilder();
        for (int i = start; i < args.Length; i++)
        {
            if (line.Length > 0) line.Append(' ');
            line.Append(Quote(args[i]));
        }
        return line.ToString();
    }

    static string Quote(string arg)
    {
        if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
        var quoted = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') quoted.Append('\\', slashes * 2 + 1);
            else quoted.Append('\\', slashes);
            slashes = 0;
            quoted.Append(c);
        }
        quoted.Append('\\', slashes * 2);
        return quoted.Append('"').ToString();
    }
}
