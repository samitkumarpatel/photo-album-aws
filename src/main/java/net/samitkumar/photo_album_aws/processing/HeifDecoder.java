package net.samitkumar.photo_album_aws.processing;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

/**
 * Converts HEIC, HEIF and AVIF to JPEG with libheif's command line tool, because Java has no decoder for them. The
 * Lambda image installs it (see Dockerfile); on a machine without it these photos are kept without derivatives.
 *
 * <p>A separate process also means a malformed file can only crash the tool, not the worker.
 */
final class HeifDecoder {
    private static final Logger log = LoggerFactory.getLogger(HeifDecoder.class);
    /** The tool's current name, then the one older distributions use. */
    private static final List<String> COMMANDS = List.of("heif-dec", "heif-convert");
    /** Well inside the worker's 120 s timeout; a 12 MP photo takes about a second. */
    private static final long TIMEOUT_SECONDS = 60;

    private HeifDecoder() {}

    /**
     * Writes an upright JPEG into {@code directory}: libheif applies the container's rotation and mirroring, so the
     * EXIF orientation must not be applied again. Empty if no tool is installed or it cannot read the file.
     */
    static Optional<Path> toJpeg(Path file, Path directory) throws IOException {
        Path output = directory.resolve("decoded.jpg"), messages = directory.resolve("messages.txt");
        for (String command : COMMANDS) {
            Process process;
            try {
                process = new ProcessBuilder(command, "-q", "95", file.toString(), output.toString())
                        .redirectErrorStream(true).redirectOutput(messages.toFile()).start();
            } catch (IOException e) {
                log.debug("{} is not available: {}", command, e.toString());
                continue;
            }
            try {
                if (!process.waitFor(TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                    log.warn("{} did not finish within {} s", command, TIMEOUT_SECONDS);
                    return Optional.empty();
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted while decoding", e);
            } finally {
                process.destroyForcibly();
            }
            if (process.exitValue() != 0) {
                String text = new String(Files.readAllBytes(messages), java.nio.charset.StandardCharsets.ISO_8859_1).strip();
                log.warn("{} failed with {}: {}", command, process.exitValue(), text.substring(Math.max(0, text.length() - 500)));
                return Optional.empty();
            }
            return firstImage(directory, output);
        }
        log.warn("Neither of {} is installed, so HEIC and AVIF photos get no thumbnails", COMMANDS);
        return Optional.empty();
    }

    /** A file holding several images is written as decoded-1.jpg, decoded-2.jpg and so on. */
    private static Optional<Path> firstImage(Path directory, Path output) throws IOException {
        if (Files.exists(output)) return Optional.of(output);
        Path numbered = directory.resolve("decoded-1.jpg");
        return Files.exists(numbered) ? Optional.of(numbered) : Optional.empty();
    }

    static void deleteDirectory(Path directory) throws IOException {
        try (Stream<Path> files = Files.list(directory)) {
            for (Path file : files.toList()) Files.deleteIfExists(file);
        }
        Files.deleteIfExists(directory);
    }
}
